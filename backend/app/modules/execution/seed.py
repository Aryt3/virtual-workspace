"""Demo runs for the seeded project, so Home, the board and the task view have agents to show.

Nothing here starts a container or calls a model: the rows are written as they would look mid-flight. A seeded
run has no agent loop behind it, so `recover()` leaves it alone and it cannot be paused or messaged; answering
its question moves it on one step (`on_answer`) and Stop ends it like any other run.
"""

from datetime import timedelta

from sqlalchemy import func, select

from app.core import db
from app.core.agent_tree import upsert_node
from app.core.events import publish
from app.core.models import AgentNode, Decision, Project, Task, User, now, to_dict

from .models import SEED_PREFIX, ExecutionRun, ExecutionRunLog
from .runner import log_dict, manager

# The board module's demo project and people, found by name: modules do not import each other.
PROJECT_NAME = "Acme Customer Portal"
OWNER_EMAIL = "ada@demo.local"  # the first demo user: the waiting run and its question are theirs
MODEL = "claude-opus-5-5"

QUESTION = (
    "The orders table has no index on customer_id, and the list endpoint filters on it. "
    "Add the index in this migration, or leave the schema as it is?"
)
OPTIONS = ["Add the index", "Leave the schema"]

# (key, parent, source, name, role, status, goal, summary)
Spec = tuple[str, str | None, str, str, str, str, str, str]

WAITING_RUN = {
    "key": "orders",
    "task": "Orders API",
    "status": "waiting",
    "started_minutes_ago": 42,
    "nodes": [
        ("lead", None, "docker", "Lead", "lead engineer", "running",
         "Orders API\n\nREST endpoints for listing and viewing orders, backed by Postgres.",
         "Schema is in; the endpoints are waiting on one answer about an index, tests are being written."),
        ("schema", "lead", "docker", "Schema", "postgres", "done",
         "Create the orders and order_items tables with a migration.",
         "Migration 0007 creates orders and order_items; applied to the dev database."),
        ("endpoints", "lead", "docker", "Endpoints", "python", "waiting",
         "GET /orders and GET /orders/{id} with pagination and a status filter.", ""),
        ("tests", "lead", "docker", "Tests", "qa", "running",
         "Cover the list and detail endpoints, including an empty customer.",
         "9 of 14 tests written; building fixtures for cancelled orders."),
        ("fixtures", "tests", "docker", "Fixtures", "python", "pending",
         "Factory data for customers with zero, one and many orders.", ""),
        ("naming", "lead", "dots", "API naming check", "reviewer", "running",
         "Check the response fields against the portal's existing API.",
         "Comparing field names with the tickets API; placed_at differs from created_at there."),
        ("pg", "schema", "grok", "Postgres review", "reviewer", "done",
         "Review migration 0007 for locks and missing constraints.",
         "No long locks. Suggested a foreign key from order_items to orders; added."),
    ],
    "asking": "endpoints",
    # (minutes after the start, node, kind, text)
    "log": [
        (0, None, "system", "Run started"),
        (1, "lead", "message", "Plan: schema first, then the two endpoints and their tests side by side."),
        (6, "schema", "tool_call", "bash: alembic revision -m 'orders and order_items'"),
        (9, "schema", "message", "Migration 0007 creates orders and order_items; applied to the dev database."),
        (14, "pg", "message", "No long locks. Suggested a foreign key from order_items to orders."),
        (21, "endpoints", "message", "GET /orders returns a page of 20, newest first. Filtering by customer scans the table."),
        (24, "endpoints", "message", f"Asking the team: {QUESTION}"),
        (33, "tests", "tool_call", "bash: pytest tests/test_orders.py -q"),
        (34, "tests", "tool_result", "9 passed in 1.42s"),
        (38, "naming", "message", "placed_at here, created_at in the tickets API. Flagged for the lead."),
    ],
}

DONE_RUN = {
    "key": "wireframes",
    "task": "Design portal wireframes",
    "status": "done",
    "started_minutes_ago": 26 * 60,
    "took_minutes": 23,
    "nodes": [
        ("lead", None, "docker", "Lead", "lead engineer", "done",
         "Design portal wireframes\n\nLow-fi wireframes for login, order list and ticket form.",
         "Three wireframes are in /workspace/wireframes with a short README; the copy was reviewed."),
        ("login", "lead", "docker", "Login screen", "design", "done",
         "Wireframe the login and password reset screens.", "login.html and reset.html, both keyboard-reachable."),
        ("orders", "lead", "docker", "Order list", "design", "done",
         "Wireframe the order list with status badges and an empty state.",
         "orders.html with five sample orders and the empty state."),
        ("ticket", "lead", "docker", "Ticket form", "design", "done",
         "Wireframe the support ticket form with attachments.",
         "ticket.html with inline validation and a success state."),
        ("copy", "lead", "grok", "Copy review", "reviewer", "done",
         "Read every label and message for tone and clarity.", "Shortened four labels; no jargon left."),
    ],
    "asking": None,
    "log": [
        (0, None, "system", "Run started"),
        (1, "lead", "message", "Three screens, one agent each. I assemble and review at the end."),
        (8, "login", "message", "login.html and reset.html done."),
        (12, "orders", "message", "orders.html done, with the empty state."),
        (15, "ticket", "message", "ticket.html done, with inline validation."),
        (19, "copy", "message", "Shortened four labels; no jargon left."),
        (23, "lead", "message", "Three wireframes are in /workspace/wireframes with a short README."),
        (23, None, "system", "Run finished"),
    ],
}


def _id(run_key: str, part: str) -> str:
    return f"{SEED_PREFIX}{run_key}-{part}"


async def seed_runs() -> dict:
    """Write the demo runs unless they exist. Returns the ids of the runs that exist afterwards."""
    async with db.SessionLocal() as session:
        project = await session.scalar(select(Project).where(Project.name == PROJECT_NAME))
        owner = await session.scalar(select(User).where(User.email == OWNER_EMAIL))
        if not project or not owner:
            return {"runs": []}
        project_id, owner_id = project.id, owner.id
    run_ids = []
    for spec in (DONE_RUN, WAITING_RUN):
        run_id = await _seed_run(spec, project_id, owner_id)
        if run_id:
            run_ids.append(run_id)
    return {"runs": run_ids}


async def _seed_run(spec: dict, project_id: str, owner_id: str) -> str | None:
    run_id = _id(spec["key"], "run")
    async with db.SessionLocal() as session:
        if await session.get(ExecutionRun, run_id):
            return run_id
        task = await session.scalar(
            select(Task).where(Task.project_id == project_id, Task.title == spec["task"])
        )
        if not task:
            return None
        started = now() - timedelta(minutes=spec["started_minutes_ago"])
        finished = started + timedelta(minutes=spec["took_minutes"]) if "took_minutes" in spec else None
        user_id = task.assignee_id or owner_id
        asking = spec["asking"]
        decision_id = _id(spec["key"], "decision")
        depth: dict[str | None, int] = {None: -1}
        for i, (key, parent, source, name, role, status, goal, summary) in enumerate(spec["nodes"]):
            node_id = _id(spec["key"], key)
            depth[key] = depth[parent] + 1
            meta: dict = {"run_id": run_id, "depth": depth[key], "model": MODEL}
            if key == asking:
                meta |= {
                    "activity": f"Waiting for an answer: {QUESTION}",
                    "decision_id": decision_id,
                    "asked_user_id": user_id,
                }
                summary = meta["activity"]
            session.add(
                AgentNode(
                    id=node_id,
                    project_id=project_id,
                    task_id=task.id,
                    parent_id=_id(spec["key"], parent) if parent else None,
                    owner_user_id=user_id,
                    source=source,
                    external_id=None if source == "docker" else node_id,
                    name=name,
                    role=role,
                    goal=goal,
                    summary=summary,
                    status=status,
                    meta=meta,
                    created_at=started + timedelta(seconds=30 * i),
                    updated_at=finished or now(),
                )
            )
        for seq, (minute, key, kind, text) in enumerate(spec["log"], start=1):
            session.add(
                ExecutionRunLog(
                    run_id=run_id,
                    seq=seq,
                    node_id=_id(spec["key"], key) if key else None,
                    kind=kind,
                    text=text,
                    at=started + timedelta(minutes=minute),
                )
            )
        decision = None
        if asking:
            decision = Decision(
                id=decision_id,
                user_id=user_id,
                kind="agent_blocked",
                question=QUESTION,
                options=OPTIONS,
                context={"run_id": run_id, "node_id": _id(spec["key"], asking), "task_id": task.id},
                created_at=started + timedelta(minutes=24),
            )
            session.add(decision)
        session.add(
            ExecutionRun(
                id=run_id,
                task_id=task.id,
                project_id=project_id,
                user_id=user_id,
                status=spec["status"],
                root_node_id=_id(spec["key"], "lead"),
                created_at=started,
                updated_at=finished or now(),
                finished_at=finished,
            )
        )
        await session.commit()
        task_id = task.id
        decision_data = to_dict(decision) if decision else None
    await manager.touch(run_id)  # run.updated, for a Home or a board that is already open
    if decision_data:
        publish([f"user:{decision_data['user_id']}", "global"], "decision.requested", decision_data)
    if spec["status"] != "done":
        await manager._set_task_status(task_id, "in_progress", only_from="todo")
    return run_id


async def on_answer(decision: dict) -> None:
    """A seeded agent has nobody to hand the answer to: show it picked the answer up and carries on."""
    context = decision.get("context") or {}
    run_id, node_id = context.get("run_id") or "", context.get("node_id")
    if not run_id.startswith(SEED_PREFIX) or not node_id:
        return
    async with db.SessionLocal() as session:
        run = await session.get(ExecutionRun, run_id)
        node = await session.get(AgentNode, node_id)
        if not run or not node or run.status != "waiting":
            return
        meta = {k: v for k, v in (node.meta or {}).items() if k not in ("decision_id", "asked_user_id")}
        seq = (await session.scalar(
            select(func.max(ExecutionRunLog.seq)).where(ExecutionRunLog.run_id == run_id)
        ) or 0) + 1
        entry = ExecutionRunLog(
            run_id=run_id, seq=seq, node_id=node_id, kind="user", text=f"Answer: {decision.get('answer')}"
        )
        session.add(entry)
        await session.commit()
        line, task_id = log_dict(entry), run.task_id
    publish(f"task:{task_id}", "run.log", {**line, "run_id": run_id})
    summary = f"Got the answer ({decision.get('answer')}); finishing the list endpoint."
    await upsert_node(node_id, status="running", summary=summary, meta=meta | {"activity": "Got an answer"})
    await manager._update_run(None, run_id, status="running")
