"""The execution module against a scripted model and a fake container: no Docker, no API calls."""

import asyncio
import re
from datetime import datetime
from types import MappingProxyType

import pytest

from app.core.config import settings
from app.modules.execution import runner
from app.modules.execution.model import ModelTurn, ToolCall
from app.modules.execution.routes import with_depth
from app.modules.execution.runner import manager
from app.modules.execution.sandbox import ExecResult, SandboxInfo, truncate

_ids = iter(range(1, 10_000))


def use(*calls: tuple[str, dict], text: str = "", stop_reason: str = "tool_use") -> ModelTurn:
    """A model turn that calls tools."""
    tool_calls = [ToolCall(f"toolu_{next(_ids)}", name, args) for name, args in calls]
    content = [{"type": "thinking", "thinking": "", "signature": "sig"}]
    if text:
        content.append({"type": "text", "text": text})
    content += [{"type": "tool_use", "id": c.id, "name": c.name, "input": c.input} for c in tool_calls]
    return ModelTurn(
        content=content, stop_reason=stop_reason, text=text, thinking="plan", tool_calls=tool_calls
    )


def say(text: str, stop_reason: str = "end_turn") -> ModelTurn:
    """A model turn that ends the agent with a final report."""
    return ModelTurn(content=[{"type": "text", "text": text}], stop_reason=stop_reason, text=text)


class FakeModel:
    """Replays a script per agent name. A step is a ModelTurn or an async function of the messages."""

    def __init__(self, **scripts):
        self.scripts = {name: list(steps) for name, steps in scripts.items()}
        self.calls: list[dict] = []

    async def turn(self, *, model, system, messages, tools):
        name = re.match(r"You are (.+?),", system).group(1)
        self.calls.append(
            {"agent": name, "model": model, "last": messages[-1], "tools": [t["name"] for t in tools]}
        )
        step = self.scripts[name].pop(0)
        return await step(messages) if callable(step) else step

    def calls_for(self, name: str) -> list[dict]:
        return [c for c in self.calls if c["agent"] == name]


class FakeSandbox:
    def __init__(self):
        self.files: dict[str, str] = {}
        self.commands: list[str] = []
        self.removed: list[str] = []
        self.listening = {3000}
        self.gate = asyncio.Event()  # a command named "gate" blocks until this is set
        self.at_gate = asyncio.Event()

    async def start(self, run_id):
        return SandboxInfo(f"container-{run_id[:6]}", 45678)

    async def exec(self, container_id, command, timeout=120):
        self.commands.append(command)
        if command == "gate":
            self.at_gate.set()
            await self.gate.wait()
        if command == "false":
            return ExecResult(1, "boom")
        return ExecResult(0, f"ran {command}")

    async def read_file(self, container_id, path):
        return self.files[path]

    async def write_file(self, container_id, path, content):
        self.files[path] = content

    async def set_preview(self, container_id, port):
        return port in self.listening

    async def remove(self, container_id):
        self.removed.append(container_id)


@pytest.fixture
async def env(client):
    """A user, a project and a task, with the Docker and model layers replaced by fakes."""
    from app.core import db
    from app.core.models import Project, Task

    user = (await client.post("/api/users", json={"name": "Ada", "email": "ada@example.com"})).json()
    async with db.SessionLocal() as session:
        project = Project(
            name="Shop", client="ACME", description="A web shop", repo_url="https://example.com/r.git"
        )
        session.add(project)
        await session.flush()
        task = Task(project_id=project.id, title="Build the landing page", description="Hero and footer")
        session.add(task)
        await session.commit()
        ids = {"project_id": project.id, "task_id": task.id}

    real = manager.sandbox, manager.model
    manager.sandbox, manager.model = FakeSandbox(), FakeModel()
    manager.runs.clear()

    class Env:
        user_id = user["id"]
        headers = MappingProxyType({"X-User-Id": user["id"]})
        project_id, task_id = ids["project_id"], ids["task_id"]
        sandbox = manager.sandbox

        def script(self, **scripts) -> FakeModel:
            manager.model = FakeModel(**scripts)
            return manager.model

        async def deploy(self) -> dict:
            res = await client.post(f"/api/tasks/{self.task_id}/deploy", headers=self.headers)
            assert res.status_code == 200, res.text
            return res.json()

        async def wait_status(self, run_id: str, *statuses: str) -> dict:
            """Wait on the in-memory state, then read the run over HTTP.

            The test database is one shared connection, so a request that lands while an agent is in the
            middle of a write would roll that write back. Tests therefore only call the API at quiet points.
            """
            state = manager.runs[run_id]

            async def reached():
                settled = state.main.done() if {"done", "failed"} & set(statuses) else True
                return settled and state.status in statuses

            await self.until(reached)
            return (await client.get(f"/api/runs/{run_id}")).json()

        async def until(self, check, timeout: float = 5):
            deadline = asyncio.get_running_loop().time() + timeout
            while True:
                value = await check()
                if value:
                    return value
                assert asyncio.get_running_loop().time() < deadline, "timed out waiting"
                await asyncio.sleep(0.01)

        async def tree(self, depth: int | None = None) -> list[dict]:
            query = "" if depth is None else f"?depth={depth}"
            return (await client.get(f"/api/tasks/{self.task_id}/tree{query}")).json()["nodes"]

        async def task(self) -> dict:
            async with db.SessionLocal() as session:
                return (await session.get(Task, self.task_id)).__dict__

    yield Env()
    for run_id in list(manager.runs):
        await manager.stop(run_id)
    manager.sandbox, manager.model = real


async def test_tree_of_agents_runs_to_review(client, env):
    a_started, b_started = asyncio.Event(), asyncio.Event()

    async def a_first(messages):
        a_started.set()
        await asyncio.wait_for(b_started.wait(), 2)  # only passes if A and B run at the same time
        return use(("bash", {"command": "npm test"}))

    async def b_first(messages):
        b_started.set()
        await asyncio.wait_for(a_started.wait(), 2)
        return use(("spawn_agent", {"name": "Grandchild", "role": "writer", "goal": "Write the copy"}))

    model = env.script(
        Lead=[
            use(
                ("report_progress", {"summary": "Splitting the work"}),
                ("spawn_agent", {"name": "A", "role": "frontend", "goal": "Build the hero"}),
                ("spawn_agent", {"name": "B", "role": "frontend", "goal": "Build the footer"}),
                text="I will split this.",
            ),
            use(("set_preview", {"port": 3000})),
            say("Landing page built and served."),
        ],
        A=[a_first, say("Hero done.")],
        B=[b_first, say("Footer done.")],
        Grandchild=[use(("write_file", {"path": "copy.md", "content": "Hello"})), say("Copy written.")],
    )

    run = await env.deploy()
    assert run["status"] == "starting" and run["task_id"] == env.task_id and run["user_id"] == env.user_id
    assert run["preview_live"] is False  # no container yet
    assert run["root_node_id"]
    assert (await env.task())["status"] == "in_progress"

    run = await env.wait_status(run["id"], "done", "failed")
    assert run["status"] == "done"
    assert run["preview_url"] == "http://localhost:45678"
    assert (await env.task())["status"] == "review"
    assert env.sandbox.files == {"copy.md": "Hello"}
    assert env.sandbox.commands[0].startswith("git clone")

    nodes = {n["name"]: n for n in await env.tree()}
    assert {name: n["depth"] for name, n in nodes.items()} == {"Lead": 0, "A": 1, "B": 1, "Grandchild": 2}
    assert all(n["status"] == "done" and n["source"] == "docker" for n in nodes.values())
    assert nodes["Lead"]["id"] == run["root_node_id"] and nodes["Lead"]["parent_id"] is None
    assert nodes["A"]["parent_id"] == nodes["Lead"]["id"] == nodes["B"]["parent_id"]
    assert nodes["Grandchild"]["parent_id"] == nodes["B"]["id"]
    assert nodes["A"]["goal"] == "Build the hero" and nodes["A"]["summary"] == "Hero done."
    assert nodes["Lead"]["summary"] == "Landing page built and served."
    assert nodes["Lead"]["meta"]["run_id"] == run["id"] and nodes["Lead"]["owner_user_id"] == env.user_id
    assert [n["name"] for n in await env.tree(depth=1)] == ["Lead", "A", "B"]
    assert [n["name"] for n in await env.tree(depth=0)] == ["Lead"]

    # Lead on the heavy model with set_preview; sub-agents on the default model without it.
    assert {c["model"] for c in model.calls_for("Lead")} == {settings.model_heavy}
    assert {c["model"] for c in model.calls if c["agent"] != "Lead"} == {settings.model_default}
    assert "set_preview" in model.calls_for("Lead")[0]["tools"]
    assert "set_preview" not in model.calls_for("A")[0]["tools"]
    # All three results of the lead's first turn come back in one user message, in call order.
    results = model.calls_for("Lead")[1]["last"]
    assert results["role"] == "user" and [r["type"] for r in results["content"]] == ["tool_result"] * 3
    assert [r["content"] for r in results["content"]] == ["Noted.", "Hero done.", "Footer done."]

    entries = (await client.get(f"/api/runs/{run['id']}/log")).json()
    assert [e["seq"] for e in entries] == list(range(1, len(entries) + 1))
    assert {"system", "thinking", "message", "tool_call", "tool_result"} <= {e["kind"] for e in entries}
    assert any(e["kind"] == "tool_call" and e["text"] == "bash: npm test" for e in entries)
    assert any(e["node_id"] == nodes["Grandchild"]["id"] for e in entries)
    later = (await client.get(f"/api/runs/{run['id']}/log?after={entries[-3]['seq']}")).json()
    assert [e["seq"] for e in later] == [e["seq"] for e in entries[-2:]]

    assert (await client.get(f"/api/tasks/{env.task_id}/run")).json()["id"] == run["id"]
    assert (await client.get(f"/api/runs?user_id={env.user_id}")).json()[0]["id"] == run["id"]
    assert (await client.get(f"/api/runs?user_id={env.user_id}&active=true")).json() == []


async def test_events_are_published(client, env):
    from app.core import events

    env.script(Lead=[use(("bash", {"command": "ls"})), say("Done.")])
    seen: list[dict] = []

    async def listen():
        async for event in events.subscribe([f"task:{env.task_id}", f"project:{env.project_id}"]):
            seen.append(event)

    listener = asyncio.create_task(listen())
    await asyncio.sleep(0)
    run = await env.deploy()
    await env.wait_status(run["id"], "done")
    await asyncio.sleep(0.05)
    listener.cancel()

    types = [e["type"] for e in seen]
    assert {"run.updated", "run.log", "agent_node.upserted", "task.updated"} <= set(types)
    task_events = [e["data"]["status"] for e in seen if e["type"] == "task.updated"]
    assert task_events == ["in_progress", "review"]
    assert [e["data"]["status"] for e in seen if e["type"] == "run.updated"][-1] == "done"


async def test_pause_holds_after_the_current_tool_call(client, env):
    model = env.script(Lead=[use(("bash", {"command": "gate"})), say("Done.")])
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)

    paused = await client.post(f"/api/runs/{run['id']}/pause", headers=env.headers)
    assert paused.json()["status"] == "paused"
    assert (await client.get("/api/runs?active=true")).json()[0]["id"] == run["id"]
    env.sandbox.gate.set()  # the tool call in flight finishes...

    async def lead_holding():
        return manager.runs[run["id"]].lead.status == "waiting"

    await env.until(lead_holding)
    await asyncio.sleep(0.05)
    assert (await env.tree())[0]["status"] == "waiting"
    assert len(model.calls_for("Lead")) == 1  # ...but no new model turn starts
    assert (await client.get(f"/api/runs/{run['id']}")).json()["status"] == "paused"

    resumed = await client.post(f"/api/runs/{run['id']}/resume", headers=env.headers)
    assert resumed.json()["status"] == "running"
    assert (await env.wait_status(run["id"], "done"))["status"] == "done"
    assert (await env.tree())[0]["status"] == "done"
    assert (await client.post(f"/api/runs/{run['id']}/pause", headers=env.headers)).status_code == 409


async def test_stop_cancels_agents_and_removes_the_container(client, env):
    env.script(
        Lead=[use(("spawn_agent", {"name": "Worker", "role": "dev", "goal": "Work"}))],
        Worker=[use(("bash", {"command": "gate"}))],
    )
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    tasks = [manager.runs[run["id"]].main, *manager.runs[run["id"]].tasks]
    assert len(tasks) == 2

    stopped = await client.post(f"/api/runs/{run['id']}/stop", headers=env.headers)
    assert stopped.json()["status"] == "stopped" and stopped.json()["preview_url"] is None
    assert env.sandbox.removed == [f"container-{run['id'][:6]}"]
    assert all(t.cancelled() for t in tasks)
    assert {n["name"]: n["status"] for n in await env.tree()} == {"Lead": "stopped", "Worker": "stopped"}
    assert (await env.task())["status"] == "todo"
    assert (await client.post(f"/api/runs/{run['id']}/resume", headers=env.headers)).status_code == 409
    assert (
        await client.post(f"/api/runs/{run['id']}/message", json={"text": "hi"}, headers=env.headers)
    ).status_code == 409
    # A stopped task can be deployed again.
    env.script(Lead=[say("Done.")])
    again = await env.deploy()
    assert again["id"] != run["id"]
    await env.wait_status(again["id"], "done")


async def test_stop_returns_the_task_to_todo(client, env):
    from app.core import events

    env.script(Lead=[use(("bash", {"command": "gate"}))])
    seen: list[dict] = []

    async def listen():
        async for event in events.subscribe([f"project:{env.project_id}"]):
            seen.append(event)

    listener = asyncio.create_task(listen())
    await asyncio.sleep(0)
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    await client.post(f"/api/runs/{run['id']}/stop", headers=env.headers)
    await asyncio.sleep(0.05)
    listener.cancel()
    assert (await env.task())["status"] == "todo"
    assert [e["data"]["status"] for e in seen if e["type"] == "task.updated"] == ["in_progress", "todo"]

    # Removing the container of a finished run leaves the task in review.
    env.script(Lead=[say("Done.")])
    done = await env.deploy()
    await env.wait_status(done["id"], "done")
    await client.post(f"/api/runs/{done['id']}/stop", headers=env.headers)
    assert (await env.task())["status"] == "review"


async def test_runs_carry_agent_counts_and_filter_by_project(client, env):
    from app.core import events

    env.script(
        Lead=[use(("spawn_agent", {"name": "Worker", "role": "dev", "goal": "Work"})), say("Done.")],
        Worker=[use(("bash", {"command": "gate"})), say("Worked.")],
    )
    seen: list[dict] = []

    async def listen():
        async for event in events.subscribe([f"task:{env.task_id}"]):
            seen.append(event)

    listener = asyncio.create_task(listen())
    await asyncio.sleep(0)
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    live = (await client.get(f"/api/runs/{run['id']}")).json()
    assert live["agent_count"] == 2 and live["agent_counts"] == {"running": 2}
    await client.post(f"/api/runs/{run['id']}/pause", headers=env.headers)
    env.sandbox.gate.set()

    async def worker_holds():
        return any(a.name == "Worker" and a.activity == "Paused" for a in manager.runs[run["id"]].agents.values())

    await env.until(worker_holds)
    paused = (await client.get(f"/api/runs/{run['id']}")).json()
    assert paused["agent_counts"]["paused"] == 1
    await client.post(f"/api/runs/{run['id']}/resume", headers=env.headers)
    await env.wait_status(run["id"], "done")
    await asyncio.sleep(0.05)
    listener.cancel()

    # An agent reported from outside belongs to the task and counts for its newest run.
    await client.post(
        "/api/agent-nodes/ingest",
        json={"source": "dots", "external_id": "c1", "task_id": env.task_id, "name": "Helper", "status": "done"},
    )
    (listed,) = (await client.get(f"/api/runs?project_id={env.project_id}")).json()
    assert listed["id"] == run["id"] and listed["agent_count"] == 3 and listed["agent_counts"] == {"done": 3}
    assert (await client.get("/api/runs?project_id=other")).json() == []
    assert (await client.get(f"/api/tasks/{env.task_id}/run")).json()["agent_count"] == 3
    # The counts travel with run.updated, so a list of runs stays current without reading trees.
    updates = [e["data"] for e in seen if e["type"] == "run.updated"]
    assert updates[-1]["agent_counts"] == {"done": 2}
    assert any(u["agent_counts"] == {"running": 2} for u in updates)


async def test_ask_human_round_trip(client, env):
    model = env.script(
        Lead=[
            use(("ask_human", {"question": "Blue or green?", "options": ["blue", "green"]})),
            say("Went with it."),
        ]
    )
    run = await env.deploy()
    run = await env.wait_status(run["id"], "waiting")

    (decision,) = (await client.get(f"/api/decisions?user_id={env.user_id}&status=pending")).json()
    assert decision["kind"] == "agent_blocked" and decision["question"] == "Blue or green?"
    assert decision["options"] == ["blue", "green"]
    (lead,) = await env.tree()
    assert decision["context"] == {"run_id": run["id"], "node_id": lead["id"], "task_id": env.task_id}
    assert lead["status"] == "waiting"
    # The node says which question it waits on and who was asked, so teammates can see it too.
    assert lead["meta"]["decision_id"] == decision["id"] and lead["meta"]["asked_user_id"] == env.user_id

    res = await client.post(f"/api/decisions/{decision['id']}/answer", json={"answer": "green"})
    assert res.status_code == 200
    await env.wait_status(run["id"], "done")
    (lead,) = await env.tree()
    assert "decision_id" not in lead["meta"] and "asked_user_id" not in lead["meta"]
    (result,) = model.calls_for("Lead")[1]["last"]["content"]
    assert result["type"] == "tool_result" and result["content"] == "The human answered: green"


async def test_stop_expires_a_pending_question(client, env):
    env.script(Lead=[use(("ask_human", {"question": "Which?"}))])
    run = await env.deploy()
    await env.wait_status(run["id"], "waiting")
    assert "decision_id" in (await env.tree())[0]["meta"]
    await client.post(f"/api/runs/{run['id']}/stop", headers=env.headers)
    assert "decision_id" not in (await env.tree())[0]["meta"]
    assert (await client.get(f"/api/decisions?user_id={env.user_id}&status=pending")).json() == []
    assert (await client.get(f"/api/decisions?user_id={env.user_id}&status=expired")).json()[0][
        "question"
    ] == "Which?"


async def test_message_reaches_the_lead_at_the_next_turn(client, env):
    model = env.script(
        Lead=[use(("bash", {"command": "gate"})), say("Switched to dark mode."), say("Added the logo too.")]
    )
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    res = await client.post(
        f"/api/runs/{run['id']}/message", json={"text": "Use dark mode"}, headers=env.headers
    )
    assert res.status_code == 200
    env.sandbox.gate.set()
    await env.wait_status(run["id"], "done")

    second = model.calls_for("Lead")[1]["last"]
    assert [b["type"] for b in second["content"]] == ["tool_result", "text"]
    assert "Use dark mode" in second["content"][1]["text"]
    assert (await env.task())["status"] == "review"

    # A message after the lead has finished picks its conversation up again.
    res = await client.post(
        f"/api/runs/{run['id']}/message", json={"text": "Add the logo"}, headers=env.headers
    )
    assert res.json()["status"] == "running"
    assert (await env.task())["status"] == "in_progress"

    await env.wait_status(run["id"], "done")
    assert len(model.calls_for("Lead")) == 3
    third = model.calls_for("Lead")[2]["last"]
    assert third["role"] == "user" and "Add the logo" in third["content"][0]["text"]
    assert (await env.tree())[0]["summary"] == "Added the logo too."
    entries = (await client.get(f"/api/runs/{run['id']}/log")).json()
    assert [e["text"] for e in entries if e["kind"] == "user"] == ["Use dark mode", "Add the logo"]


async def test_failures_and_caps(client, env, monkeypatch):
    monkeypatch.setattr(runner, "MAX_DEPTH", 1)
    model = env.script(
        Lead=[
            use(
                ("spawn_agent", {"name": "Refuser", "role": "dev", "goal": "Do it"}),
                ("spawn_agent", {"name": "Nester", "role": "dev", "goal": "Nest"}),
                ("bash", {"command": "false"}),
                ("read_file", {"path": "missing.txt"}),
                ("set_preview", {"port": 9}),
            ),
            use(("bash", {"command": "ls"}), stop_reason="max_tokens"),
            say("Partly done."),
        ],
        Refuser=[ModelTurn(content=[], stop_reason="refusal", detail="Not allowed.")],
        Nester=[
            use(("spawn_agent", {"name": "TooDeep", "role": "dev", "goal": "Deeper"})),
            say("Did it myself."),
        ],
    )
    run = await env.deploy()
    run = await env.wait_status(run["id"], "done", "failed")
    assert run["status"] == "done" and run["preview_url"] is None

    nodes = {n["name"]: n for n in await env.tree()}
    assert set(nodes) == {"Lead", "Refuser", "Nester"}  # TooDeep was never created
    assert nodes["Refuser"]["status"] == "failed" and "Not allowed." in nodes["Refuser"]["summary"]
    assert nodes["Nester"]["status"] == "done"

    spawn_refused, spawn_nested, bash, read, preview = model.calls_for("Lead")[1]["last"]["content"]
    assert spawn_refused["is_error"] and "Refuser failed" in spawn_refused["content"]
    assert spawn_nested["content"] == "Did it myself." and "is_error" not in spawn_nested
    assert bash["is_error"] and "boom" in bash["content"] and "exit code 1" in bash["content"]
    assert read["is_error"] and preview["is_error"] and "Nothing is listening" in preview["content"]
    nested = model.calls_for("Nester")[1]["last"]["content"][0]
    assert nested["is_error"] and "nested deeper" in nested["content"]
    # The turn cut off by max_tokens did not run its tool call, and the call still got a result.
    cut_off = model.calls_for("Lead")[2]["last"]["content"][0]
    assert cut_off["is_error"] and "cut off" in cut_off["content"]
    assert "ls" not in env.sandbox.commands


async def test_lead_failure_fails_the_run(client, env):
    env.script(Lead=[ModelTurn(content=[], stop_reason="refusal", detail="No.")])
    run = await env.deploy()
    run = await env.wait_status(run["id"], "done", "failed")
    assert run["status"] == "failed" and "No." in run["error"]
    assert (await env.tree())[0]["status"] == "failed"
    assert (await env.task())["status"] == "in_progress"
    # Stopping a finished run frees its container and keeps the outcome.
    stopped = await client.post(f"/api/runs/{run['id']}/stop", headers=env.headers)
    assert stopped.json()["status"] == "failed" and len(env.sandbox.removed) == 1


async def test_deploy_guards(client, env):
    assert (await client.post(f"/api/tasks/{env.task_id}/deploy")).status_code == 401
    assert (await client.post("/api/tasks/nope/deploy", headers=env.headers)).status_code == 404
    # A task that was never deployed has no run: that is an answer, not an error.
    never = await client.get(f"/api/tasks/{env.task_id}/run")
    assert never.status_code == 200 and never.json() is None
    env.script(Lead=[use(("bash", {"command": "gate"}))])
    await env.deploy()
    assert (await client.post(f"/api/tasks/{env.task_id}/deploy", headers=env.headers)).status_code == 409
    assert (await client.get("/api/runs/nope")).status_code == 404


async def test_recover_closes_runs_left_by_a_restart(client, env):
    env.script(Lead=[use(("bash", {"command": "gate"}))])
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    state = manager.runs.pop(run["id"])  # as if the process had restarted and lost its loops
    await manager._cancel_tasks(state)

    await manager.recover()
    run = (await client.get(f"/api/runs/{run['id']}")).json()
    assert run["status"] == "failed" and "restarted" in run["error"]
    assert env.sandbox.removed == [f"container-{run['id'][:6]}"]
    assert (await env.tree())[0]["status"] == "stopped"


async def test_ingest_outside_agents_into_the_tree(client, env):
    async def ingest(**body):
        return await client.post("/api/agent-nodes/ingest", json=body)

    # A child reported before its parent is adopted once the parent arrives.
    child = (
        await ingest(
            source="dots", external_id="d2", parent_external_id="d1", name="Researcher", status="running"
        )
    ).json()
    assert child["parent_id"] is None and child["task_id"] is None
    root = (
        await ingest(
            source="dots",
            external_id="d1",
            task_id=env.task_id,
            name="Dots PA",
            goal="Plan",
            status="running",
        )
    ).json()
    assert root["project_id"] == env.project_id and root["source"] == "dots"
    late = (
        await ingest(
            source="dots", external_id="d3", parent_external_id="d2", name="Reader", status="pending"
        )
    ).json()
    assert late["task_id"] == env.task_id
    # Same external id under another source is a different agent and does not resolve as a parent.
    other = (
        await ingest(
            source="grok",
            external_id="d2",
            parent_external_id="d1",
            task_id=env.task_id,
            name="Grok",
            status="done",
        )
    ).json()
    assert other["parent_id"] is None and other["id"] != child["id"]

    updated = (
        await ingest(source="dots", external_id="d2", name="Researcher", summary="Found it", status="done")
    ).json()
    assert updated["id"] == child["id"] and updated["status"] == "done" and updated["parent_id"] == root["id"]

    env.script(Lead=[say("Done.")])
    run = await env.deploy()
    await env.wait_status(run["id"], "done")
    nodes = {(n["source"], n["name"]): n["depth"] for n in await env.tree()}
    assert nodes == {
        ("dots", "Dots PA"): 0,
        ("dots", "Researcher"): 1,
        ("dots", "Reader"): 2,
        ("grok", "Grok"): 0,
        ("docker", "Lead"): 0,
    }

    assert (await ingest(source="dots", external_id="x", name="X", status="bogus")).status_code == 422
    assert (await ingest(source="docker", external_id="x", name="X", status="done")).status_code == 422
    assert (
        await ingest(source="dots", external_id="x", name="X", status="done", task_id="nope")
    ).status_code == 404


async def test_outside_agents_join_the_active_run_and_stop_with_it(client, env):
    async def ingest(**body):
        res = await client.post("/api/agent-nodes/ingest", json={"task_id": env.task_id, **body})
        assert res.status_code == 200, res.text
        return res.json()

    before = await ingest(source="dots", external_id="early", name="Early", status="done")
    assert before["parent_id"] is None  # no run yet: its own tree

    env.script(Lead=[use(("bash", {"command": "gate"})), say("Done.")])
    run = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    lead_id = run["root_node_id"]

    helper = await ingest(source="dots", external_id="h1", name="Helper", status="running")
    assert helper["parent_id"] == lead_id and helper["meta"]["run_id"] == run["id"]
    again = await ingest(source="dots", external_id="h1", name="Helper", summary="Reading", status="running")
    assert again["id"] == helper["id"] and again["parent_id"] == lead_id and again["summary"] == "Reading"
    child = await ingest(
        source="dots", external_id="h2", parent_external_id="h1", name="Child", status="pending"
    )
    assert child["parent_id"] == helper["id"] and child["meta"]["run_id"] == run["id"]
    # A node that names a parent which has not arrived yet waits for it instead of joining the lead.
    orphan = await ingest(
        source="grok", external_id="g2", parent_external_id="g1", name="Orphan", status="running"
    )
    assert orphan["parent_id"] is None
    parent = await ingest(source="grok", external_id="g1", name="Grok", status="waiting")
    assert parent["parent_id"] == lead_id
    depths = {n["name"]: n["depth"] for n in await env.tree()}
    assert depths == {"Early": 0, "Lead": 0, "Helper": 1, "Grok": 1, "Child": 2, "Orphan": 2}
    assert (await client.get(f"/api/runs/{run['id']}")).json()["agent_count"] == 6

    env.sandbox.gate.set()
    done = await env.wait_status(run["id"], "done")
    statuses = {n["name"]: n["status"] for n in await env.tree()}
    assert statuses == {
        "Early": "done", "Lead": "done", "Helper": "stopped", "Child": "stopped", "Orphan": "stopped",
        "Grok": "waiting",
    }  # fmt: skip
    assert done["agent_counts"] == {"done": 2, "stopped": 3, "waiting": 1}

    # Stopping a run closes them as well.
    env.script(Lead=[use(("bash", {"command": "gate"}))])
    env.sandbox.gate.clear()
    env.sandbox.at_gate.clear()
    second = await env.deploy()
    await asyncio.wait_for(env.sandbox.at_gate.wait(), 2)
    late = await ingest(source="dots", external_id="h3", name="Late", status="running")
    assert late["parent_id"] == second["root_node_id"]
    # One that worked under the first run's lead moves to the lead of the run it reports into now.
    moved = await ingest(source="dots", external_id="h1", name="Helper", status="done")
    assert moved["id"] == helper["id"] and moved["parent_id"] == second["root_node_id"]
    assert moved["meta"]["run_id"] == second["id"]
    await client.post(f"/api/runs/{second['id']}/stop", headers=env.headers)
    assert {n["name"]: n["status"] for n in await env.tree()}["Late"] == "stopped"
    # Each run keeps counting the outside agents that joined it; one that joined none goes with the newest.
    first = (await client.get(f"/api/runs/{run['id']}")).json()
    last = (await client.get(f"/api/runs/{second['id']}")).json()
    assert first["agent_count"] == 4  # Lead, Child, Grok, Orphan
    assert last["agent_count"] == 4  # Lead, Late, Helper, and Early which was reported before any run


async def test_share_link_is_read_only_and_needs_no_auth(client, env):
    env.script(Lead=[say("Done.")])
    run = await env.deploy()
    await env.wait_status(run["id"], "done")

    assert (await client.post(f"/api/tasks/{env.task_id}/share")).status_code == 401
    token = (await client.post(f"/api/tasks/{env.task_id}/share", headers=env.headers)).json()["token"]
    assert (await client.post(f"/api/tasks/{env.task_id}/share", headers=env.headers)).json()[
        "token"
    ] == token

    shared = (await client.get(f"/api/shared/{token}")).json()  # no X-User-Id
    assert shared["task"]["id"] == env.task_id and shared["task"]["status"] == "review"
    assert shared["run"]["id"] == run["id"] and "container_id" not in shared["run"]
    # A finished run keeps its container until it is shut down; both views say so without naming it.
    assert shared["run"]["preview_live"] is True
    assert (await client.get(f"/api/runs/{run['id']}")).json()["preview_live"] is True
    stopped = (await client.post(f"/api/runs/{run['id']}/stop", headers=env.headers)).json()
    assert stopped["preview_live"] is False and stopped["status"] == "done"
    assert (await client.get(f"/api/shared/{token}")).json()["run"]["preview_live"] is False
    assert [(n["name"], n["depth"]) for n in shared["nodes"]] == [("Lead", 0)]
    assert (await client.get("/api/shared/wrong")).status_code == 404
    assert (await client.post(f"/api/shared/{token}")).status_code == 405


async def test_share_stream_hides_the_container_like_the_shared_view(client, env):
    """`run.updated` reaches a share link without the container's id and host port, as the shared GET does."""
    import json

    from starlette.requests import Request

    from app.core import db
    from app.modules.execution.routes import shared_events

    env.script(Lead=[say("Done.")])
    run = await env.deploy()
    await env.wait_status(run["id"], "done")
    token = (await client.post(f"/api/tasks/{env.task_id}/share", headers=env.headers)).json()["token"]

    async def receive():
        return {"type": "http.disconnect"}

    async with db.SessionLocal() as session:
        request = Request({"type": "http", "method": "GET", "headers": [], "query_string": b""}, receive)
        stream = (await shared_events(token, request, session)).body_iterator
    assert await anext(stream) == ": connected\n\n"

    full = await manager._update_run(None, run["id"], error="")  # publishes run.updated with the full run
    assert full["container_id"] and full["preview_port"]  # what the team's own stream carries
    line = await asyncio.wait_for(anext(stream), 2)
    await stream.aclose()
    event = json.loads(line.split("data: ", 1)[1])
    assert event["type"] == "run.updated" and event["data"]["id"] == run["id"]
    assert "container_id" not in event["data"] and "preview_port" not in event["data"]
    assert set(event["data"]) == set((await client.get(f"/api/shared/{token}")).json()["run"])


async def test_deploy_again_removes_the_finished_runs_container(client, env):
    env.script(Lead=[say("Done.")])
    first = await env.deploy()
    await env.wait_status(first["id"], "done")
    assert env.sandbox.removed == [] and (await client.get(f"/api/runs/{first['id']}")).json()["preview_live"]

    env.script(Lead=[say("Done again.")])
    second = await env.deploy()
    # The first run's container is gone before the second run starts its own; the first run stays done.
    assert env.sandbox.removed == [f"container-{first['id'][:6]}"]
    await env.wait_status(second["id"], "done")
    old = (await client.get(f"/api/runs/{first['id']}")).json()
    assert old["status"] == "done" and old["preview_live"] is False and old["preview_url"] is None
    assert (await client.get(f"/api/runs/{second['id']}")).json()["preview_live"] is True
    assert env.sandbox.removed == [f"container-{first['id'][:6]}"]


def test_truncate_keeps_head_and_tail():
    text = "a" * 50 + "b" * 50
    out = truncate(text, 20)
    assert out.startswith("a" * 10) and out.endswith("b" * 10) and "80 characters truncated" in out
    assert truncate("short", 20) == "short"


def test_depth_survives_cycles_and_missing_parents():
    from app.core.models import AgentNode, now

    def node(id, parent):
        return AgentNode(id=id, parent_id=parent, name=id, created_at=now(), updated_at=now())

    nodes = [node("a", "b"), node("b", "a"), node("c", "gone"), node("d", "c")]
    depths = {n["id"]: n["depth"] for n in with_depth(nodes)}
    assert depths["c"] == 0 and depths["d"] == 1 and sorted([depths["a"], depths["b"]]) == [0, 1]


async def test_demo_seed_is_idempotent_and_survives_a_restart(client, env):
    """The demo seed writes runs, agents, a question, an offer, notes and a meeting once, however often it runs."""

    async def seed_all():
        board = (await client.post("/api/dev/seed")).json()
        pa = (await client.post("/api/pa/seed", json={})).json()
        runs = (await client.post("/api/dev/seed/runs")).json()
        return board, pa, runs

    async def state(project_id, ada):
        runs = (await client.get("/api/runs", params={"project_id": project_id})).json()
        trees = {r["id"]: (await client.get(f"/api/tasks/{r['task_id']}/tree")).json()["nodes"] for r in runs}
        logs = {r["id"]: (await client.get(f"/api/runs/{r['id']}/log")).json() for r in runs}
        decisions = (await client.get("/api/decisions", params={"user_id": ada})).json()
        memory = (await client.get(f"/api/projects/{project_id}/memory")).json()
        meetings = (await client.get("/api/pa/meetings", params={"project_id": project_id})).json()
        return runs, trees, logs, decisions, memory, meetings

    board, pa, seeded = await seed_all()
    project_id, ada = board["project"]["id"], board["users"][0]["id"]
    assert len(seeded["runs"]) == 2 and pa["meeting_id"]
    first = await state(project_id, ada)
    runs, trees, logs, decisions, memory, meetings = first

    by_status = {r["status"]: r for r in runs}
    assert set(by_status) == {"done", "waiting"}
    for run in runs:
        assert run["demo"] is True and run["preview_live"] is False and run["container_id"] is None
        sources = {n["source"] for n in trees[run["id"]]}
        assert "docker" in sources and len(trees[run["id"]]) == run["agent_count"] >= 4
        assert len(logs[run["id"]]) >= 3
    waiting = by_status["waiting"]
    assert {n["source"] for n in trees[waiting["id"]]} >= {"docker", "dots", "grok"}
    assert waiting["user_id"] == ada and waiting["agent_counts"]["waiting"] == 1
    kinds = sorted(d["kind"] for d in decisions if d["status"] == "pending")
    assert kinds == ["agent_blocked", "task_offer"]
    asked = next(n for n in trees[waiting["id"]] if n["status"] == "waiting")
    blocked = next(d for d in decisions if d["kind"] == "agent_blocked")
    assert asked["meta"]["decision_id"] == blocked["id"] and asked["meta"]["asked_user_id"] == ada
    assert blocked["context"]["run_id"] == waiting["id"]
    assert 2 <= len([m for m in memory if m["kind"] != "meeting"]) <= 3
    assert [m["status"] for m in meetings] == ["scheduled"]
    assert meetings[0]["log"][-1]["kind"] == "summary" and meetings[0]["slot_start"]
    assert datetime.fromisoformat(meetings[0]["slot_start"]).weekday() < 5

    await seed_all()
    assert await state(project_id, ada) == first

    # A restart must leave the waiting demo run alone: there was never a loop to lose.
    await manager.recover()
    assert (await client.get(f"/api/runs/{waiting['id']}")).json()["status"] == "waiting"
    # It has nothing to pause or message, and says so instead of failing.
    assert (await client.post(f"/api/runs/{waiting['id']}/pause", headers=env.headers)).status_code == 409
    sent = await client.post(f"/api/runs/{waiting['id']}/message", json={"text": "hi"}, headers=env.headers)
    assert sent.status_code == 409

    # Answering the question moves the agent on; the seed does not ask again.
    answered = await client.post(f"/api/decisions/{blocked['id']}/answer", json={"answer": "Add the index"})
    assert answered.status_code == 200

    async def moved_on():
        return (await client.get(f"/api/runs/{waiting['id']}")).json()["status"] == "running"

    await env.until(moved_on)
    node = next(n for n in (await client.get(f"/api/tasks/{waiting['task_id']}/tree")).json()["nodes"]
                if n["id"] == asked["id"])
    assert node["status"] == "running" and "decision_id" not in node["meta"]
    await seed_all()
    pending = (await client.get("/api/decisions", params={"user_id": ada, "status": "pending"})).json()
    assert [d["kind"] for d in pending] == ["task_offer"]

    # Stop ends it like any run, without a container to remove.
    removed = len(env.sandbox.removed)
    stopped = (await client.post(f"/api/runs/{waiting['id']}/stop", headers=env.headers)).json()
    assert stopped["status"] == "stopped" and len(env.sandbox.removed) == removed
    nodes = (await client.get(f"/api/tasks/{waiting['task_id']}/tree")).json()["nodes"]
    assert not [n for n in nodes if n["status"] in ("running", "waiting", "pending")]
