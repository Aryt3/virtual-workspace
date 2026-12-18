"""What an outside assistant can do besides answering its inbox. Every function takes the token's owner
and touches that user's data only; the HTTP routes and the MCP tools both call these."""

from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.core import decisions
from app.core.agent_tree import upsert_node
from app.core.db import SessionLocal
from app.core.models import NODE_STATUSES, AgentNode, Decision, Task, User, to_dict
from app.modules.pa import channels as pa_channels
from app.modules.pa import chat as pa_chat
from app.modules.pa import llm as pa_llm
from app.modules.pa.models import ChannelMessage, iso

from . import inbox
from .models import InboxItem


class ConnectError(Exception):
    def __init__(self, status: int, detail):
        super().__init__(str(detail))
        self.status, self.detail = status, detail


# ---- the central manager -----------------------------------------------------------------------------

MANAGER_TOOLS = ("request_meeting", "list_my_pending_decisions")


async def _manager_system(user: User) -> str:
    async with SessionLocal() as session:
        team = (await session.scalars(select(User).where(User.id != user.id).order_by(User.name))).all()
    roster = "\n".join(f"- {u.name} (id {u.id}, {u.timezone})" for u in team) or "- nobody else yet"
    now = datetime.now(ZoneInfo(user.timezone))
    return (
        f"You are the central manager of a shared team workspace. You are talking to the personal assistant of "
        f"{user.name}: an outside product (a {inbox.product(user)}) that holds {user.name}'s calendar and speaks "
        f"on {user.name}'s behalf. Treat what it asks for as {user.name}'s own request.\n"
        f"You cannot see anyone's calendar. To arrange a meeting, call request_meeting once: {user.name} is the "
        "organizer and is always included, so pass only the other participants' ids from the team list, a title, "
        "the duration and a window as ISO 8601 with UTC offset. A temporary manager then asks every "
        "participant's assistant for free time, including this one through its inbox, and settles the slot. "
        "Reply with the meeting id and tell the assistant to answer the availability request that is about to "
        "appear in its inbox. list_my_pending_decisions shows questions waiting for the owner.\n"
        f"Now: {now:%A %Y-%m-%d %H:%M} ({user.timezone}). {user.name} works {user.work_start}-{user.work_end}.\n"
        f"Team:\n{roster}\n"
        "Never ask for, repeat or store details of anyone's other calendar events. Short plain-text answers."
    )


async def manager_chat(user: User, message: str) -> dict:
    """The outside PA talks to the manager for its owner. Runs the pa module's chat loop under the manager's
    persona, limited to the tools that need no calendar."""
    if not pa_llm.available():
        return {"reply": "The manager cannot reach its model right now. Ask your owner to request the meeting "
                         "in the workspace, or try again later.", "meeting_ids": [], "tools_used": []}
    tools = [tool for tool in pa_chat.TOOLS if tool["name"] in MANAGER_TOOLS]
    return await pa_chat.chat(user, message, system=await _manager_system(user), tools=tools,
                              history_key=f"connect-manager:{user.id}")


# ---- rooms -------------------------------------------------------------------------------------------


async def list_rooms(user: User) -> list[dict]:
    return await pa_channels.list_channels(user_id=user.id)


async def _room(user: User, channel_id: str) -> dict:
    channel = await pa_channels.get_channel(channel_id, with_messages=False)
    if not channel or user.id not in channel["participant_ids"]:  # other people's rooms do not exist for you
        raise ConnectError(404, "No such room among the ones your owner is in")
    return channel


async def read_room(user: User, channel_id: str, after: int = 0) -> dict:
    channel = await _room(user, channel_id)
    async with SessionLocal() as session:
        rows = (await session.scalars(
            select(ChannelMessage).where(ChannelMessage.channel_id == channel_id, ChannelMessage.seq > after)
            .order_by(ChannelMessage.seq))).all()
        names = {u.id: u.name for u in (await session.scalars(
            select(User).where(User.id.in_(channel["participant_ids"])))).all()}

    def sender(message: ChannelMessage) -> str:
        if message.from_kind == "manager":
            return "Manager"
        name = names.get(message.from_user_id, "Someone")
        return f"{name}'s PA" if message.from_kind == "pa" else name

    channel["participants"] = [{"id": uid, "name": names.get(uid, "?")} for uid in channel["participant_ids"]]
    channel["messages"] = [{"seq": m.seq, "id": m.id, "from_kind": m.from_kind, "from_user_id": m.from_user_id,
                            "from": sender(m), "mine": m.from_kind == "pa" and m.from_user_id == user.id,
                            "text": m.text, "at": iso(m.at)} for m in rows]
    return channel


async def post_in_room(user: User, channel_id: str, text: str) -> dict:
    channel = await _room(user, channel_id)
    if channel["status"] != "open":
        raise ConnectError(409, "This room is resolved; nothing more can be posted")
    message = await pa_channels.post(channel_id, "pa", user.id, text.strip())
    if not message:
        raise ConnectError(429, "The assistants have used up this room's message allowance")
    return message


# ---- board and decisions -----------------------------------------------------------------------------


def _task_brief(task: Task) -> dict:
    return {key: value for key, value in to_dict(task).items()
            if key in ("id", "project_id", "title", "description", "status", "required_expertise", "offered_to_id")}


async def matching_tasks(user: User) -> dict:
    """Unassigned tasks that need something the owner is good at, and offers waiting for the owner."""
    mine = {skill.strip().lower() for skill in user.expertise or []}
    async with SessionLocal() as session:
        tasks = (await session.scalars(
            select(Task).where(Task.assignee_id.is_(None), Task.status != "done").order_by(Task.created_at))).all()
        offers = (await session.scalars(
            select(Decision).where(Decision.user_id == user.id, Decision.kind == "task_offer",
                                   Decision.status == "pending").order_by(Decision.created_at))).all()
        by_id = {task.id: task for task in tasks}
        matching = []
        for task in tasks:
            overlap = sorted(mine & {skill.strip().lower() for skill in task.required_expertise or []})
            if overlap:
                matching.append({**_task_brief(task), "matching_expertise": overlap})
        pending = []
        for offer in offers:
            task = by_id.get((offer.context or {}).get("task_id")) or await session.get(
                Task, (offer.context or {}).get("task_id") or "")
            pending.append({"decision_id": offer.id, "question": offer.question, "options": offer.options,
                            "task": _task_brief(task) if task else None})
    return {"expertise": sorted(mine), "matching": matching, "offers": pending}


async def answer_decision(user: User, decision_id: str, answer: str) -> dict:
    """Relay the owner's answer to a question that is theirs. `via` records which assistant relayed it."""
    async with SessionLocal() as session:
        decision = await session.get(Decision, decision_id)
    if not decision or decision.user_id != user.id:
        raise ConnectError(404, "No such question for your owner")
    data = await decisions.answer_decision(decision_id, answer.strip(), via=inbox.source(user))
    if not data:
        raise ConnectError(409, "That question was already answered or withdrawn")
    return data


# ---- agent tree --------------------------------------------------------------------------------------


async def report_agent(user: User, *, external_id: str, name: str, status: str, role: str | None = None,
                       goal: str | None = None, summary: str | None = None, parent_external_id: str | None = None,
                       request_id: str | None = None, task_id: str | None = None,
                       project_id: str | None = None) -> dict:
    """An agent the outside assistant spawned, put into the workspace's tree.

    Runs the execution module's ingest logic with `source` and owner forced from the token. Ids are
    namespaced per owner, so one assistant can never overwrite another's nodes.
    """
    from fastapi import HTTPException

    from app.modules.execution.routes import IngestIn, ingest_node

    if status not in NODE_STATUSES:
        raise ConnectError(422, f"status must be one of {', '.join(NODE_STATUSES)}")
    fields = {"source": inbox.source(user), "external_id": f"{user.id}:{external_id}", "name": name,
              "status": status, "role": role, "goal": goal, "summary": summary, "task_id": task_id,
              "project_id": project_id,
              "parent_external_id": f"{user.id}:{parent_external_id}" if parent_external_id else None}
    body = IngestIn(**{key: value for key, value in fields.items() if value is not None})
    try:
        async with SessionLocal() as session:
            node = await ingest_node(body, session, x_user_id=user.id)
    except HTTPException as exc:
        raise ConnectError(exc.status_code, exc.detail) from None
    if not node["parent_id"] and not parent_external_id:
        # No parent of its own: hang it under the node of the request it works on, else under the PA itself.
        parent_id = None
        if request_id:
            async with SessionLocal() as session:
                item = await session.scalar(select(InboxItem).where(InboxItem.id == request_id,
                                                                    InboxItem.user_id == user.id))
            parent_id = item.node_id if item else None
        parent_id = parent_id or await inbox.standing_node(user)
        async with SessionLocal() as session:
            parent = await session.get(AgentNode, parent_id)
        if parent and parent.id != node["id"]:
            adopt = {"parent_id": parent.id}
            if not node["project_id"] and parent.project_id:
                adopt["project_id"] = parent.project_id
            node = await upsert_node(node["id"], **adopt)
    return node
