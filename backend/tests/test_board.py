import asyncio
import contextlib

import pytest

from app.core import events


@contextlib.contextmanager
def bus(*topics):
    """Collect every event published on `topics` while the block runs."""
    queue: asyncio.Queue = asyncio.Queue()
    for t in topics:
        events._subscribers[t].add(queue)
    got: list[dict] = []
    try:
        yield got, queue
    finally:
        for t in topics:
            events._subscribers[t].discard(queue)


def drain(queue) -> list[dict]:
    out = []
    while not queue.empty():
        out.append(queue.get_nowait())
    return out


async def until(predicate, timeout=2.0):
    for _ in range(int(timeout / 0.02)):
        if await predicate():
            return True
        await asyncio.sleep(0.02)
    raise AssertionError("condition not met in time")


async def make_user(client, name, expertise):
    res = await client.post(
        "/api/users", json={"name": name, "email": f"{name.lower()}@x.test", "expertise": expertise}
    )
    return res.json()


async def make_project(client, name="P"):
    return (await client.post("/api/projects", json={"name": name, "client": "C"})).json()


async def test_project_and_task_crud_publishes(client):
    with bus("global") as (_, gq):
        project = await make_project(client)
        evs = drain(gq)
    assert [e["type"] for e in evs] == ["project.created"] and evs[0]["data"]["id"] == project["id"]
    assert (await client.get(f"/api/projects/{project['id']}")).json()["name"] == "P"
    assert any(p["id"] == project["id"] for p in (await client.get("/api/projects")).json())
    assert (await client.get("/api/projects/nope")).status_code == 404

    pid = project["id"]
    with bus(f"project:{pid}", "global") as (_, q):
        a = (await client.post(f"/api/projects/{pid}/tasks", json={"title": "A"})).json()
        b = (await client.post(f"/api/projects/{pid}/tasks", json={"title": "B"})).json()
        created = drain(q)
    assert a["status"] == "backlog" and b["position"] > a["position"]
    assert [e["type"] for e in created] == ["task.created", "task.created"]
    assert created[0]["data"] == a  # full task dict, one copy per subscriber

    # Move B to the top of "todo" (frontend sends a position between neighbours).
    with bus(f"project:{pid}") as (_, pq), bus("global") as (_, gq):
        moved = (await client.patch(f"/api/tasks/{b['id']}", json={"status": "todo", "position": 0.5})).json()
        pe, ge = drain(pq), drain(gq)
    assert moved["status"] == "todo" and moved["position"] == 0.5
    assert [e["type"] for e in pe] == ["task.updated"] and pe[0]["data"]["status"] == "todo"
    assert [e["type"] for e in ge] == ["task.updated"]

    # Status change without position goes to the bottom of the new column.
    moved2 = (await client.patch(f"/api/tasks/{a['id']}", json={"status": "todo"})).json()
    assert moved2["position"] > 0.5
    assert (await client.patch(f"/api/tasks/{a['id']}", json={"status": "bogus"})).status_code == 422

    tasks = (await client.get(f"/api/projects/{pid}/tasks")).json()
    assert [t["title"] for t in tasks] == ["B", "A"]

    with bus(f"project:{pid}", "global") as (_, q):
        res = await client.delete(f"/api/tasks/{a['id']}")
        deleted = drain(q)
    assert res.status_code == 200
    assert [e["type"] for e in deleted] == ["task.deleted"] and deleted[0]["data"]["id"] == a["id"]
    assert len((await client.get(f"/api/projects/{pid}/tasks")).json()) == 1
    assert (await client.delete(f"/api/tasks/{a['id']}")).status_code == 404


async def test_matching_prefers_overlap_then_load(client):
    pid = (await make_project(client))["id"]
    ada = await make_user(client, "Ada", ["python", "backend"])
    bob = await make_user(client, "Bob", ["python", "backend"])
    await make_user(client, "Cy", ["frontend"])
    # Ada already has an open task, so Bob wins the tie.
    await client.post(
        f"/api/projects/{pid}/tasks", json={"title": "busy", "assignee_id": ada["id"], "status": "todo"}
    )
    task = (
        await client.post(
            f"/api/projects/{pid}/tasks", json={"title": "API", "required_expertise": ["Python", "backend"]}
        )
    ).json()
    res = (await client.post(f"/api/tasks/{task['id']}/offer", json={})).json()
    assert res["task"]["offered_to_id"] == bob["id"]
    assert res["decision"]["kind"] == "task_offer" and res["decision"]["user_id"] == bob["id"]
    assert res["decision"]["options"] == ["accept", "delegate"]
    assert res["decision"]["context"] == {"task_id": task["id"]}

    ranked = (await client.get(f"/api/tasks/{task['id']}/candidates")).json()
    assert [r["user"]["name"] for r in ranked] == ["Bob", "Ada", "Cy"]
    assert ranked[0]["overlap"] == 2 and ranked[1]["open_tasks"] == 1


async def test_offer_accept(client):
    pid = (await make_project(client))["id"]
    ada = await make_user(client, "Ada", ["design"])
    task = (
        await client.post(f"/api/projects/{pid}/tasks", json={"title": "T", "required_expertise": ["design"]})
    ).json()
    with bus(f"user:{ada['id']}") as (_, uq):
        offer = (await client.post(f"/api/tasks/{task['id']}/offer", json={})).json()
        types = [e["type"] for e in drain(uq)]
    assert "decision.requested" in types and "task.updated" in types
    mine = (await client.get(f"/api/users/{ada['id']}/tasks")).json()
    assert [t["id"] for t in mine] == [task["id"]]

    with bus(f"project:{pid}") as (_, pq):
        r = await client.post(f"/api/decisions/{offer['decision']['id']}/answer", json={"answer": "accept"})
        assert r.status_code == 200

        async def accepted():
            t = next(
                t for t in (await client.get(f"/api/projects/{pid}/tasks")).json() if t["id"] == task["id"]
            )
            return t["assignee_id"] == ada["id"]

        await until(accepted)
        evs = drain(pq)
    t = evs[-1]["data"]
    assert evs[-1]["type"] == "task.updated"
    assert t["assignee_id"] == ada["id"] and t["status"] == "todo" and t["offered_to_id"] is None


async def test_delegate_chain_never_reoffers(client):
    from app.core.decisions import answer_decision

    pid = (await make_project(client))["id"]
    ada = await make_user(client, "Ada", ["python", "ml"])
    bob = await make_user(client, "Bob", ["python"])
    cy = await make_user(client, "Cy", ["frontend"])
    task = (
        await client.post(
            f"/api/projects/{pid}/tasks", json={"title": "Model", "required_expertise": ["python", "ml"]}
        )
    ).json()
    tid = task["id"]

    async def current():
        return next(t for t in (await client.get(f"/api/projects/{pid}/tasks")).json() if t["id"] == tid)

    async def pending_for(uid):
        ds = (await client.get("/api/decisions", params={"user_id": uid, "status": "pending"})).json()
        return [d for d in ds if d["context"].get("task_id") == tid]

    first = (await client.post(f"/api/tasks/{tid}/offer", json={})).json()
    assert first["task"]["offered_to_id"] == ada["id"]

    # Ada delegates -> next best match (Bob).
    await answer_decision(first["decision"]["id"], "delegate")
    await until(lambda: _eq(current, "offered_to_id", bob["id"]))
    [bob_decision] = await pending_for(bob["id"])

    # Bob delegates explicitly back to Ada, who already delegated -> skipped, falls to Cy.
    await answer_decision(bob_decision["id"], f"delegate:{ada['id']}")
    await until(lambda: _eq(current, "offered_to_id", cy["id"]))

    # Explicit offer to someone who delegated is refused.
    assert (await client.post(f"/api/tasks/{tid}/offer", json={"user_id": ada["id"]})).status_code == 409

    # Cy delegates; nobody left -> offer cleared.
    [cy_decision] = await pending_for(cy["id"])
    await answer_decision(cy_decision["id"], "delegate")
    await until(lambda: _eq(current, "offered_to_id", None))
    assert (await client.post(f"/api/tasks/{tid}/offer", json={})).status_code == 409


async def test_delegate_to_named_user_and_superseded_offer(client):
    from app.core.decisions import answer_decision

    pid = (await make_project(client))["id"]
    ada = await make_user(client, "Ada", ["python"])
    bob = await make_user(client, "Bob", ["python"])
    cy = await make_user(client, "Cy", ["go"])
    tid = (
        await client.post(f"/api/projects/{pid}/tasks", json={"title": "T", "required_expertise": ["python"]})
    ).json()["id"]

    async def current():
        return next(t for t in (await client.get(f"/api/projects/{pid}/tasks")).json() if t["id"] == tid)

    first = (await client.post(f"/api/tasks/{tid}/offer", json={"user_id": ada["id"]})).json()
    await answer_decision(first["decision"]["id"], f"delegate:{cy['id']}")
    await until(lambda: _eq(current, "offered_to_id", cy["id"]))

    # Manager re-offers to Bob; Cy's pending decision expires and a late answer is ignored.
    cy_pending = (
        await client.get("/api/decisions", params={"user_id": cy["id"], "status": "pending"})
    ).json()
    await client.post(f"/api/tasks/{tid}/offer", json={"user_id": bob["id"]})
    assert await answer_decision(cy_pending[0]["id"], "accept") is None
    t = await current()
    assert t["offered_to_id"] == bob["id"] and t["assignee_id"] is None


async def _eq(getter, key, value):
    return (await getter())[key] == value


async def test_plan_creates_tasks_and_agent_node(client, monkeypatch):
    from app.modules.board import planner

    pid = (await make_project(client, "Shop"))["id"]
    await make_user(client, "Ada", ["python", "backend"])
    await make_user(client, "Alan", ["frontend", "design"])
    seen = {}

    async def fake_llm(brief, project, vocab):
        seen.update(brief=brief, project=project, vocab=vocab)
        return planner.Plan(
            summary="Build a shop.",
            tasks=[
                planner.PlannedTask(
                    title=f"Task {i}", description="d", required_expertise=["Python", "cobol"]
                )
                for i in range(5)
            ],
        )

    monkeypatch.setattr(planner, "call_llm", fake_llm)
    with bus(f"project:{pid}") as (_, q):
        res = await client.post(f"/api/projects/{pid}/plan", json={"brief": "Sell socks online"})
        evs = drain(q)
    assert res.status_code == 200
    tasks = res.json()
    assert len(tasks) == 5 and all(t["required_expertise"] == ["python"] for t in tasks)
    assert seen["vocab"] == ["backend", "design", "frontend", "python"] and seen["project"]["name"] == "Shop"
    types = [e["type"] for e in evs]
    assert types.count("task.created") == 5
    nodes = [e["data"] for e in evs if e["type"] == "agent_node.upserted"]
    assert nodes[0]["status"] == "running" and nodes[-1]["status"] == "done"
    assert nodes[-1]["project_id"] == pid and nodes[-1]["source"] == "platform"
    assert (await client.post("/api/projects/nope/plan", json={"brief": "x"})).status_code == 404


async def test_plan_failure_marks_node_failed(client, monkeypatch):
    from app.modules.board import planner

    pid = (await make_project(client))["id"]

    async def boom(*a):
        raise RuntimeError("api down")

    monkeypatch.setattr(planner, "call_llm", boom)
    with bus(f"project:{pid}") as (_, q):
        res = await client.post(f"/api/projects/{pid}/plan", json={"brief": "x"})
        evs = drain(q)
    assert res.status_code == 502
    assert evs[-1]["type"] == "agent_node.upserted" and evs[-1]["data"]["status"] == "failed"


async def test_seed_is_idempotent(client):
    first = (await client.post("/api/dev/seed")).json()
    second = (await client.post("/api/dev/seed")).json()
    assert len(first["users"]) == 4 and len(first["tasks"]) >= 3
    assert first["project"]["id"] == second["project"]["id"]
    assert [t["id"] for t in first["tasks"]] == [t["id"] for t in second["tasks"]]
    assert len((await client.get("/api/users")).json()) == 4
    assert len((await client.get("/api/projects")).json()) == 1


@pytest.mark.parametrize("answer", ["yes", "ACCEPT"])
async def test_accept_aliases(client, answer):
    from app.core.decisions import answer_decision

    pid = (await make_project(client))["id"]
    ada = await make_user(client, "Ada", [])
    tid = (await client.post(f"/api/projects/{pid}/tasks", json={"title": "T"})).json()["id"]
    offer = (await client.post(f"/api/tasks/{tid}/offer")).json()
    await answer_decision(offer["decision"]["id"], answer)

    async def done():
        return (await client.get(f"/api/users/{ada['id']}/tasks")).json()[0]["assignee_id"] == ada["id"]

    await until(done)


async def test_get_single_task(client):
    project = (await client.post("/api/projects", json={"name": "One"})).json()
    task = (await client.post(f"/api/projects/{project['id']}/tasks", json={"title": "Read me"})).json()
    res = await client.get(f"/api/tasks/{task['id']}")
    assert res.status_code == 200
    assert res.json()["title"] == "Read me"
    assert res.json()["created_at"].endswith("+00:00")  # stored naive in SQLite, served as UTC
    assert (await client.get("/api/tasks/nope")).status_code == 404


async def test_starter_project_is_created_once_and_has_no_people(client):
    from app.modules.board import starter

    assert await starter.ensure() is True
    assert await starter.ensure() is False
    projects = (await client.get("/api/projects")).json()
    assert [p["name"] for p in projects] == ["Website relaunch"]
    tasks = (await client.get(f"/api/projects/{projects[0]['id']}/tasks")).json()
    assert len(tasks) == len(starter.STARTER_TASKS) and all(t["assignee_id"] is None for t in tasks)
    assert (await client.get("/api/users")).json() == []
