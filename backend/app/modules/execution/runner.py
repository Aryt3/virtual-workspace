"""Runs: one container per deployed task and a tree of agent loops working in it.

Each agent is an asyncio task running a model tool loop. Its tools act on the run's container. The lead can
spawn sub-agents, which can spawn their own; every agent is an `AgentNode` so the UI can draw the tree live.
"""

import asyncio
import contextlib
import functools
import logging
import shlex
from dataclasses import dataclass, field
from datetime import UTC

from sqlalchemy import select

from app.core import db, decisions
from app.core.agent_tree import upsert_node
from app.core.config import settings
from app.core.events import publish
from app.core.models import AgentNode, Decision, Project, Task, now, to_dict

from .model import AnthropicModel, ModelClient, ToolCall
from .models import ACTIVE_STATUSES, SEED_PREFIX, ExecutionRun, ExecutionRunLog, run_dict
from .prompts import lead_system, sub_system, tools_for
from .sandbox import WORKDIR, DockerSandbox, Sandbox, preview_url, truncate

log = logging.getLogger(__name__)

# Safety caps. There is no spend limit; these only stop a runaway tree.
MAX_DEPTH = 4  # the lead is depth 0, so at most 5 levels
MAX_AGENTS = 24  # per run, lead included

BASH_DEFAULT_TIMEOUT = 120
BASH_MAX_TIMEOUT = 900
MAX_TRUNCATED_TURNS = 3  # consecutive turns cut off by max_tokens before an agent gives up
ASK_POLL_SECONDS = 20
LOG_TEXT_LIMIT = 6000
SUMMARY_LIMIT = 4000
LIVE_NODE_STATUSES = ("pending", "running", "waiting")


class RunError(Exception):
    """A request that cannot be carried out in the run's current state. Routes turn it into 409."""


class AgentFailed(Exception):
    pass


@dataclass
class Agent:
    node_id: str
    name: str
    role: str
    goal: str
    depth: int
    model: str
    system: str
    is_lead: bool = False
    status: str = "pending"
    summary: str = ""
    activity: str = ""
    reported: bool = False  # has called report_progress; until then the summary mirrors the last tool call
    asking: dict | None = None  # {decision_id, asked_user_id} while it waits for a human, for the node's meta
    messages: list[dict] = field(default_factory=list)


@dataclass
class RunState:
    """What a live run keeps in memory. The row in `execution_runs` is the durable part."""

    run_id: str
    task_id: str
    project_id: str
    user_id: str
    project_name: str
    repo_url: str | None
    status: str = "starting"
    container_id: str | None = None
    preview_port: int | None = None
    seq: int = 0
    paused: bool = False
    asking: int = 0  # agents currently waiting on a human
    finished: bool = False
    lead: Agent | None = None
    main: asyncio.Task | None = None
    agents: dict[str, Agent] = field(default_factory=dict)
    tasks: set[asyncio.Task] = field(default_factory=set)
    inbox: list[str] = field(default_factory=list)  # user messages waiting for the lead's next turn
    unpaused: asyncio.Event = field(default_factory=asyncio.Event)


def container_name(run_id: str) -> str:
    return f"workspace-run-{run_id[:12]}"


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _describe(call: ToolCall) -> str:
    """One line for the log and the node's activity."""
    args = call.input
    match call.name:
        case "bash":
            return f"bash: {args.get('command', '')}"
        case "read_file":
            return f"read_file: {args.get('path', '')}"
        case "write_file":
            return f"write_file: {args.get('path', '')} ({len(str(args.get('content', '')))} chars)"
        case "spawn_agent":
            return f"spawn_agent: {args.get('name', '')} ({args.get('role', '')}): {args.get('goal', '')}"
        case "report_progress":
            return f"report_progress: {args.get('summary', '')}"
        case "ask_human":
            return f"ask_human: {args.get('question', '')}"
        case "set_preview":
            return f"set_preview: {args.get('port', '')}"
    return f"{call.name}: {args}"


def _serialized(method):
    """Run a database step one at a time and to completion, even if the calling agent is cancelled meanwhile.

    Many agent loops write at once. Serializing keeps SQLite free of lock errors, and finishing the step keeps
    a cancelled loop (stop) from abandoning a connection in the middle of a transaction.
    """

    @functools.wraps(method)
    async def wrapper(self, *args, **kwargs):
        async def run():
            async with self._lock():
                return await method(self, *args, **kwargs)

        return await asyncio.shield(asyncio.ensure_future(run()))

    return wrapper


class RunManager:
    def __init__(self) -> None:
        self.sandbox: Sandbox = DockerSandbox()
        self.model: ModelClient = AnthropicModel()
        self.runs: dict[str, RunState] = {}
        self._loop_lock: tuple[asyncio.AbstractEventLoop, asyncio.Lock] | None = None

    def _lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if not self._loop_lock or self._loop_lock[0] is not loop:
            self._loop_lock = (loop, asyncio.Lock())
        return self._loop_lock[1]

    @_serialized
    async def _upsert(self, node_id: str | None = None, **fields) -> dict:
        return await upsert_node(node_id, **fields)

    @_serialized
    async def _ask(self, *args) -> dict:
        return await decisions.ask_user(*args)

    @_serialized
    async def _create_run(self, task_id: str, project_id: str, user_id: str) -> str:
        async with db.SessionLocal() as session:
            active = await session.scalar(
                select(ExecutionRun).where(
                    ExecutionRun.task_id == task_id, ExecutionRun.status.in_(ACTIVE_STATUSES)
                )
            )
            if active:
                raise RunError("This task already has an active run")
            run = ExecutionRun(task_id=task_id, project_id=project_id, user_id=user_id)
            session.add(run)
            await session.commit()
            return run.id

    async def _runs_with_container(self, task_id: str, except_id: str) -> list[str]:
        async with db.SessionLocal() as session:
            query = select(ExecutionRun.id).where(
                ExecutionRun.task_id == task_id,
                ExecutionRun.id != except_id,
                ExecutionRun.container_id.is_not(None),
            )
            return list((await session.scalars(query)).all())

    # ---- persistence helpers -------------------------------------------------------------------------

    @_serialized
    async def _update_run(self, rs: RunState | None, run_id: str, **fields) -> dict:
        async with db.SessionLocal() as session:
            run = await session.get(ExecutionRun, run_id)
            for key, value in fields.items():
                setattr(run, key, value)
            await session.commit()
            data = await run_dict(session, run)
        if rs and "status" in fields:
            rs.status = fields["status"]
        publish([f"task:{data['task_id']}", f"user:{data['user_id']}", "global"], "run.updated", data)
        return data

    async def _sync_status(self, rs: RunState) -> None:
        """Derive the run's status from what its agents are doing."""
        if rs.finished or rs.status == "starting":
            return
        status = "paused" if rs.paused else "waiting" if rs.asking else "running"
        if status != rs.status:
            await self._update_run(rs, rs.run_id, status=status)

    @_serialized
    async def _set_task_status(self, task_id: str, status: str, only_from: str | None = None) -> None:
        async with db.SessionLocal() as session:
            task = await session.get(Task, task_id)
            if not task or task.status == status or (only_from and task.status != only_from):
                return
            task.status = status
            await session.commit()
            data = to_dict(task)
        publish([f"project:{data['project_id']}", f"task:{task_id}", "global"], "task.updated", data)

    @_serialized
    async def _log(self, rs: RunState, node_id: str | None, kind: str, text: str) -> None:
        rs.seq += 1
        entry = ExecutionRunLog(
            run_id=rs.run_id, seq=rs.seq, node_id=node_id, kind=kind, text=_clip(text, LOG_TEXT_LIMIT)
        )
        async with db.SessionLocal() as session:
            session.add(entry)
            await session.commit()
            data = log_dict(entry)
        publish(f"task:{rs.task_id}", "run.log", {**data, "run_id": rs.run_id})

    async def _node(self, rs: RunState, agent: Agent, *, activity: str | None = None, **fields) -> None:
        if activity is not None:
            agent.activity = _clip(activity, 300)
            if not agent.reported:
                fields.setdefault("summary", agent.activity)
        counted = (agent.status, agent.activity == "Paused")
        for key, value in fields.items():
            setattr(agent, key, value)
        meta = {"run_id": rs.run_id, "depth": agent.depth, "model": agent.model, "activity": agent.activity}
        await self._upsert(agent.node_id, **fields, meta=meta | (agent.asking or {}))
        if counted != (agent.status, agent.activity == "Paused"):
            await self._update_run(rs, rs.run_id)  # the run dict carries agent counts: tell the lists


    # ---- lifecycle -----------------------------------------------------------------------------------

    async def deploy(self, task: Task, project: Project, user_id: str) -> dict:
        run_id = await self._create_run(task.id, project.id, user_id)
        # "Deploy again": an earlier, finished run may still hold its container for the preview. The new
        # run replaces it, so that container goes first instead of staying up with nobody to stop it.
        for old_id in await self._runs_with_container(task.id, run_id):
            await self.stop(old_id)

        rs = RunState(
            run_id=run_id,
            task_id=task.id,
            project_id=project.id,
            user_id=user_id,
            project_name=project.name,
            repo_url=project.repo_url,
        )
        rs.unpaused.set()
        goal = f"{task.title}\n\n{task.description}".strip()
        lead = await self._create_agent(rs, None, "Lead", "lead engineer", goal)
        rs.lead = lead
        brief = f"Your task: {task.title}\n\n{task.description}".strip()
        if project.description:
            brief += f"\n\nAbout the project ({project.name}, client: {project.client or 'n/a'}): {project.description}"
        if project.repo_url:
            brief += f"\n\nThe project repository {project.repo_url} has been cloned into {WORKDIR}."
        else:
            brief += f"\n\n{WORKDIR} starts empty."
        lead.messages = [{"role": "user", "content": [{"type": "text", "text": brief}]}]

        self.runs[run_id] = rs
        data = await self._update_run(rs, run_id, root_node_id=lead.node_id)
        await self._set_task_status(task.id, "in_progress")
        rs.main = asyncio.create_task(self._main(rs, fresh=True))
        return data

    async def _create_agent(
        self, rs: RunState, parent: Agent | None, name: str, role: str, goal: str
    ) -> Agent:
        is_lead = parent is None
        model = settings.model_heavy if is_lead else settings.model_default
        depth = 0 if is_lead else parent.depth + 1
        system = lead_system(name, rs.project_name) if is_lead else sub_system(name, role, rs.project_name)
        node = await self._upsert(
            project_id=rs.project_id,
            task_id=rs.task_id,
            parent_id=None if is_lead else parent.node_id,
            owner_user_id=rs.user_id,
            source="docker",
            name=name,
            role=role,
            goal=goal,
            status="pending",
            meta={"run_id": rs.run_id, "depth": depth, "model": model, "activity": ""},
        )
        agent = Agent(node["id"], name, role, goal, depth, model, system, is_lead=is_lead)
        rs.agents[agent.node_id] = agent
        if not is_lead:  # deploy publishes the run itself once the lead exists
            await self._update_run(rs, rs.run_id)
        return agent

    async def _main(self, rs: RunState, fresh: bool) -> None:
        """The run's top-level task: prepare the container, run the lead, record the outcome."""
        try:
            if fresh:
                await self._log(rs, None, "system", "Starting the workspace container")
                info = await self.sandbox.start(rs.run_id)
                rs.container_id, rs.preview_port = info.container_id, info.preview_port
                await self._update_run(
                    rs, rs.run_id, container_id=info.container_id, preview_port=info.preview_port
                )
                if rs.repo_url:
                    clone = await self.sandbox.exec(
                        rs.container_id, f"git clone -- {shlex.quote(rs.repo_url)} .", timeout=600
                    )
                    outcome = "Cloned" if clone.exit_code == 0 else "Could not clone"
                    await self._log(rs, None, "system", f"{outcome} {rs.repo_url}\n{clone.output}".strip())
                    if clone.exit_code != 0:
                        rs.lead.messages[0]["content"].append(
                            {"type": "text", "text": f"Note: cloning the repository failed:\n{clone.output}"}
                        )
            rs.status = "running"  # leaves "starting" so _sync_status takes over
            await self._update_run(rs, rs.run_id, status="paused" if rs.paused else "running")
            await self._agent_loop(rs, rs.lead)
        except asyncio.CancelledError:
            raise  # stop() records the outcome
        except Exception as exc:
            if not isinstance(exc, AgentFailed):
                log.exception("Run %s failed", rs.run_id)
            rs.finished = True
            await self._cancel_tasks(rs, except_current=True)
            if rs.lead.status in LIVE_NODE_STATUSES:  # failed before or outside the lead's own loop
                await self._node(rs, rs.lead, status="failed", summary=_clip(f"Failed: {exc}", SUMMARY_LIMIT))
            await self._close_nodes(rs, "stopped")
            await self._close_outside_nodes(rs.task_id)
            await self._log(rs, None, "error", f"Run failed: {exc}")
            await self._update_run(rs, rs.run_id, status="failed", error=str(exc), finished_at=now())
        else:
            rs.finished = True
            await self._close_outside_nodes(rs.task_id)
            await self._log(rs, None, "system", "Run finished; the task is ready for review")
            await self._update_run(rs, rs.run_id, status="done", finished_at=now())
            await self._set_task_status(rs.task_id, "review", only_from="in_progress")

    async def _cancel_tasks(self, rs: RunState, except_current: bool = False) -> None:
        current = asyncio.current_task()
        pending = [
            t for t in [rs.main, *rs.tasks] if t and not t.done() and not (except_current and t is current)
        ]
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

    async def _close_nodes(self, rs: RunState, status: str) -> None:
        for agent in rs.agents.values():
            if agent.status in LIVE_NODE_STATUSES:
                await self._node(rs, agent, status=status)

    async def _close_outside_nodes(self, task_id: str) -> None:
        """Agents reported from outside for this task rarely say when they finish. Once the run is over,
        the ones still shown as working are stopped, so the tree does not keep running forever."""
        async with db.SessionLocal() as session:
            node_ids = (
                await session.scalars(
                    select(AgentNode.id).where(
                        AgentNode.task_id == task_id,
                        AgentNode.source != "docker",
                        AgentNode.status.in_(("pending", "running")),
                    )
                )
            ).all()
        for node_id in node_ids:
            await self._upsert(node_id, status="stopped")

    async def touch(self, run_id: str) -> dict:
        """Publish the run as it is now, after something it counts (its agents) changed."""
        return await self._update_run(None, run_id)

    # ---- controls ------------------------------------------------------------------------------------

    def _live(self, run_id: str) -> RunState:
        rs = self.runs.get(run_id)
        if not rs or rs.finished:
            raise RunError("This run is not active")
        return rs

    async def pause(self, run_id: str) -> dict:
        rs = self._live(run_id)
        rs.paused = True
        rs.unpaused.clear()
        await self._log(rs, None, "system", "Paused: agents hold after their current step")
        if rs.status == "starting":
            return await self._get_run(run_id)
        return await self._update_run(rs, run_id, status="paused")

    async def resume(self, run_id: str) -> dict:
        rs = self._live(run_id)
        rs.paused = False
        rs.unpaused.set()
        await self._log(rs, None, "system", "Resumed")
        await self._sync_status(rs)
        return await self._get_run(run_id)

    async def message(self, run_id: str, text: str) -> dict:
        rs = self.runs.get(run_id)
        if not rs or (rs.finished and (rs.status != "done" or not rs.container_id)):
            raise RunError("This run is not active")
        rs.inbox.append(text)
        await self._log(rs, rs.lead.node_id, "user", text)
        if rs.finished:
            # The lead already reported. Its conversation is still in memory, so pick it up again.
            rs.finished = False
            await self._update_run(rs, run_id, status="paused" if rs.paused else "running", finished_at=None)
            await self._set_task_status(rs.task_id, "in_progress", only_from="review")
            rs.main = asyncio.create_task(self._main(rs, fresh=False))
        return await self._get_run(run_id)

    async def stop(self, run_id: str) -> dict:
        """Cancel every agent loop and remove the container. On a finished run this only removes the container."""
        run = await self._get_run(run_id)
        rs = self.runs.pop(run_id, None)
        active = run["status"] in ACTIVE_STATUSES
        if rs:
            rs.finished = True
            await self._cancel_tasks(rs)
            await self._close_nodes(rs, "stopped")
            await self._expire_decisions(run_id, run["user_id"])
            await self._log(rs, None, "system", "Stopped; the container was removed")
        elif active:
            # No loop behind it (a demo run, or one a restart left behind): close what the rows still show.
            await self._close_run_nodes(run_id, run["task_id"])
            await self._expire_decisions(run_id, run["user_id"])
        if not run_id.startswith(SEED_PREFIX):  # a demo run never had a container
            # A container whose id never reached us (stopped mid-start) is still found by its name.
            await self.sandbox.remove((rs and rs.container_id) or run["container_id"] or container_name(run_id))
        fields: dict = {"preview_url": None, "container_id": None}
        if active:
            fields |= {"status": "stopped", "finished_at": now()}
            await self._close_outside_nodes(run["task_id"])
        data = await self._update_run(rs, run_id, **fields)
        if active:
            # Nobody is working on it any more, so it goes back to the column it was deployed from.
            await self._set_task_status(run["task_id"], "todo", only_from="in_progress")
        return data

    async def _close_run_nodes(self, run_id: str, task_id: str) -> None:
        """Stop the agents of a run that has no loop in this process, from the rows alone."""
        async with db.SessionLocal() as session:
            nodes = await session.scalars(
                select(AgentNode).where(AgentNode.task_id == task_id, AgentNode.status.in_(LIVE_NODE_STATUSES))
            )
            closing = [n for n in nodes if (n.meta or {}).get("run_id") == run_id]
            # A stopped agent asks nothing any more: its question leaves the node with it.
            updates = [
                (n.id, {k: v for k, v in (n.meta or {}).items() if k not in ("decision_id", "asked_user_id")})
                for n in closing
            ]
        for node_id, meta in updates:
            await self._upsert(node_id, status="stopped", meta=meta)

    @_serialized
    async def _get_run(self, run_id: str) -> dict:
        async with db.SessionLocal() as session:
            return await run_dict(session, await session.get(ExecutionRun, run_id))

    @_serialized
    async def _expire_decisions(self, run_id: str, user_id: str) -> None:
        """Questions from a stopped run can no longer be used; core has no call for this, so write the table."""
        async with db.SessionLocal() as session:
            pending = await session.scalars(
                select(Decision).where(
                    Decision.kind == "agent_blocked",
                    Decision.status == "pending",
                    Decision.user_id == user_id,
                )
            )
            for decision in pending:
                if (decision.context or {}).get("run_id") == run_id:
                    decision.status = "expired"
            await session.commit()

    async def recover(self) -> None:
        """After a backend restart no loop is running: close the runs that were active and free their containers."""
        async with db.SessionLocal() as session:
            runs = (
                await session.scalars(select(ExecutionRun).where(ExecutionRun.status.in_(ACTIVE_STATUSES)))
            ).all()
            # Demo runs (see seed.py) were never running here, so there is nothing to close.
            orphans = [
                (r.id, r.task_id, r.user_id, r.container_id)
                for r in runs
                if r.id not in self.runs and not r.id.startswith(SEED_PREFIX)
            ]
        for run_id, task_id, user_id, container_id in orphans:
            await self._close_run_nodes(run_id, task_id)
            await self._close_outside_nodes(task_id)
            await self._expire_decisions(run_id, user_id)
            with contextlib.suppress(Exception):
                await self.sandbox.remove(container_id or container_name(run_id))
            await self._update_run(
                None,
                run_id,
                status="failed",
                error="The backend restarted while this run was active",
                preview_url=None,
                container_id=None,
                finished_at=now(),
            )

    # ---- the agent loop ------------------------------------------------------------------------------

    async def _checkpoint(self, rs: RunState, agent: Agent) -> None:
        """Hold here while the run is paused."""
        if rs.unpaused.is_set():
            return
        await self._node(rs, agent, status="waiting", activity="Paused")
        await rs.unpaused.wait()
        await self._node(rs, agent, status="running", activity="Resumed")

    async def _agent_loop(self, rs: RunState, agent: Agent) -> str:
        """Run one agent to its final report. Raises AgentFailed if it cannot finish."""
        await self._node(rs, agent, status="running")
        try:
            report = await self._converse(rs, agent)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            reason = str(exc) or type(exc).__name__
            await self._log(rs, agent.node_id, "error", reason)
            await self._node(rs, agent, status="failed", summary=_clip(f"Failed: {reason}", SUMMARY_LIMIT))
            raise AgentFailed(f"{agent.name} failed: {reason}") from exc
        report = report or agent.summary or "(finished without a report)"
        agent.activity = ""
        await self._node(rs, agent, status="done", summary=_clip(report, SUMMARY_LIMIT))
        return report

    async def _converse(self, rs: RunState, agent: Agent) -> str:
        tools = tools_for(agent.is_lead)
        truncated = 0
        while True:
            await self._checkpoint(rs, agent)
            if agent.is_lead and rs.inbox:
                self._inject(agent, rs.inbox)
            turn = await self.model.turn(
                model=agent.model, system=agent.system, messages=agent.messages, tools=tools
            )
            agent.messages.append({"role": "assistant", "content": turn.content})
            if turn.thinking:
                await self._log(rs, agent.node_id, "thinking", turn.thinking)
            if turn.text:
                await self._log(rs, agent.node_id, "message", turn.text)

            if turn.stop_reason == "refusal":
                raise AgentFailed(f"The model declined to continue. {turn.detail}".strip())

            if turn.stop_reason == "max_tokens":
                truncated += 1
                if truncated > MAX_TRUNCATED_TURNS:
                    raise AgentFailed("The model kept running into its output limit")
                note = "Your last response was cut off at the output limit. Continue in smaller steps."
                if turn.tool_calls:
                    # A cut-off call may have incomplete input, so none of them run. Every call still gets a result.
                    results = [
                        {
                            "type": "tool_result",
                            "tool_use_id": call.id,
                            "content": f"Not run. {note}",
                            "is_error": True,
                        }
                        for call in turn.tool_calls
                    ]
                else:
                    results = [{"type": "text", "text": note}]
                agent.messages.append({"role": "user", "content": results})
                continue
            truncated = 0

            if not turn.tool_calls:
                if turn.stop_reason == "pause_turn":
                    continue
                if agent.is_lead and rs.inbox:
                    continue  # a message arrived during the last turn; answer it before finishing
                return turn.text

            results = await self._run_tools(rs, agent, turn.tool_calls)
            agent.messages.append({"role": "user", "content": results})

    @staticmethod
    def _inject(agent: Agent, inbox: list[str]) -> None:
        """Put waiting user messages into the next request, after any tool results of the last turn."""
        blocks = [
            {"type": "text", "text": f"Message from the team member watching this run:\n{text}"}
            for text in inbox
        ]
        inbox.clear()
        last = agent.messages[-1]
        if last["role"] == "user":
            last["content"].extend(blocks)
        else:
            agent.messages.append({"role": "user", "content": blocks})

    async def _run_tools(self, rs: RunState, agent: Agent, calls: list[ToolCall]) -> list[dict]:
        """Run one turn's tool calls and return one tool_result per call, in order.

        Calls are taken in order. An ordinary tool runs to completion before the next call; a spawned agent
        starts and keeps running alongside the rest, so agents spawned in one turn work concurrently.
        """
        outcomes: dict[str, tuple[str, bool]] = {}
        spawns: list[tuple[ToolCall, asyncio.Task]] = []
        for call in calls:
            await self._checkpoint(rs, agent)
            line = _describe(call)
            await self._log(rs, agent.node_id, "tool_call", line)
            if call.name != "report_progress":
                await self._node(rs, agent, activity=line)
            try:
                if call.name == "spawn_agent":
                    child = await self._spawn(rs, agent, call.input)
                    task = asyncio.create_task(self._agent_loop(rs, child))
                    rs.tasks.add(task)
                    task.add_done_callback(rs.tasks.discard)
                    spawns.append((call, task))
                    continue
                outcomes[call.id] = await self._tool(rs, agent, call), False
                await self._log(
                    rs, agent.node_id, "tool_result", f"{call.name}: {_clip(outcomes[call.id][0], 2000)}"
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001  (any tool failure goes back to the model as an error result)
                outcomes[call.id] = f"Error: {str(exc) or type(exc).__name__}", True
                await self._log(
                    rs, agent.node_id, "tool_result", f"{call.name}: {_clip(outcomes[call.id][0], 2000)}"
                )

        spawned = {call.id for call, _ in spawns}  # their results are logged when the agents report back
        if spawns:
            reports = await asyncio.gather(*(task for _, task in spawns), return_exceptions=True)
            for (call, _), report in zip(spawns, reports, strict=True):
                if isinstance(report, asyncio.CancelledError):
                    raise report
                failed = isinstance(report, BaseException)
                outcomes[call.id] = (str(report) if failed else report), failed

        return [
            await self._result(rs, agent, call, *outcomes[call.id], log=call.id in spawned) for call in calls
        ]

    async def _result(
        self, rs: RunState, agent: Agent, call: ToolCall, text: str, is_error: bool, log: bool
    ) -> dict:
        if log:
            await self._log(rs, agent.node_id, "tool_result", f"{call.name}: {_clip(text, 2000)}")
        result = {"type": "tool_result", "tool_use_id": call.id, "content": text or "(no output)"}
        if is_error:
            result["is_error"] = True
        return result

    async def _spawn(self, rs: RunState, parent: Agent, args: dict) -> Agent:
        name, goal = str(args["name"]).strip(), str(args["goal"]).strip()
        if not name or not goal:
            raise ValueError("spawn_agent needs a name and a goal")
        if parent.depth + 1 > MAX_DEPTH:
            raise ValueError(
                f"Agents cannot be nested deeper than {MAX_DEPTH} levels. Do this part yourself."
            )
        if len(rs.agents) >= MAX_AGENTS:
            raise ValueError(f"This run already used its {MAX_AGENTS} agents. Do this part yourself.")
        child = await self._create_agent(rs, parent, name, str(args.get("role", "")).strip(), goal)
        child.messages = [{"role": "user", "content": [{"type": "text", "text": goal}]}]
        return child

    async def _tool(self, rs: RunState, agent: Agent, call: ToolCall) -> str:
        args = call.input
        match call.name:
            case "bash":
                timeout = min(
                    max(int(args.get("timeout_seconds") or BASH_DEFAULT_TIMEOUT), 1), BASH_MAX_TIMEOUT
                )
                result = await self.sandbox.exec(rs.container_id, str(args["command"]), timeout=timeout)
                text = result.output.rstrip() or "(no output)"
                if result.timed_out:
                    text += (
                        f"\n[timed out after {timeout}s and was killed. A long-running process must be started in "
                        "the background with its output redirected to a file.]"
                    )
                    raise ValueError(text)
                if result.exit_code != 0:
                    raise ValueError(f"{text}\n[exit code {result.exit_code}]")
                return text
            case "read_file":
                return truncate(await self.sandbox.read_file(rs.container_id, str(args["path"])))
            case "write_file":
                content = str(args["content"])
                await self.sandbox.write_file(rs.container_id, str(args["path"]), content)
                return f"Wrote {len(content)} characters to {args['path']}"
            case "report_progress":
                agent.reported = True
                await self._node(rs, agent, summary=_clip(str(args["summary"]), SUMMARY_LIMIT))
                return "Noted."
            case "ask_human":
                return await self._ask_human(rs, agent, args)
            case "set_preview" if agent.is_lead:
                port = int(args["port"])
                if not 1 <= port <= 65535:
                    raise ValueError("port must be between 1 and 65535")
                if not await self.sandbox.set_preview(rs.container_id, port):
                    raise ValueError(
                        f"Nothing is listening on port {port} in the container yet. Start the app in the "
                        "background, check its log, then call set_preview again."
                    )
                url = preview_url(rs.preview_port)
                await self._update_run(rs, rs.run_id, preview_url=url)
                return f"The preview is live for the team at {url}"
        raise ValueError(f"Unknown tool: {call.name}")

    async def _ask_human(self, rs: RunState, agent: Agent, args: dict) -> str:
        question = str(args["question"])
        options = [str(option) for option in args.get("options") or []]
        decision = await self._ask(
            rs.user_id,
            "agent_blocked",
            question,
            options,
            {"run_id": rs.run_id, "node_id": agent.node_id, "task_id": rs.task_id},
        )
        rs.asking += 1
        # On the node while it waits, so everyone looking at the tree can see the question and who has it.
        agent.asking = {"decision_id": decision["id"], "asked_user_id": rs.user_id}
        try:
            await self._node(rs, agent, status="waiting", activity=f"Waiting for an answer: {question}")
            await self._sync_status(rs)
            answer = None
            while (
                answer is None
            ):  # re-check in short waits, so an answer that lands between calls is not missed
                answer = await decisions.wait_for_answer(decision["id"], timeout=ASK_POLL_SECONDS)
        finally:
            rs.asking -= 1
            agent.asking = None  # the next write of the node (answered, or stopped) drops it from meta
        await self._node(rs, agent, status="running", activity="Got an answer")
        await self._sync_status(rs)
        return f"The human answered: {answer}"


def log_dict(entry: ExecutionRunLog) -> dict:
    return {
        "seq": entry.seq,
        "node_id": entry.node_id,
        "kind": entry.kind,
        "text": entry.text,
        "at": (entry.at if entry.at.tzinfo else entry.at.replace(tzinfo=UTC)).isoformat() if entry.at else None,
    }


manager = RunManager()
