"""Board logic shared by the routes, the decision handler, the planner and the seed."""

from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import db
from app.core.decisions import ask_user
from app.core.events import publish
from app.core.models import Decision, Project, Task, User, to_dict

from .models import BoardOffer

POSITION_STEP = 1000.0
ACCEPT_ANSWERS = {"accept", "accepted", "yes", "y", "1", "ok"}
DELEGATE_ANSWERS = {"delegate", "delegated", "no", "n", "2", "decline"}


# ---------- events ----------


def task_topics(task: dict) -> list[str]:
    topics = [f"project:{task['project_id']}", "global", f"task:{task['id']}"]
    for key in ("assignee_id", "offered_to_id"):
        if task.get(key):
            topics.append(f"user:{task[key]}")
    return topics


def publish_task(event: str, task: dict, extra_users: list[str | None] = ()) -> None:
    topics = task_topics(task) + [f"user:{u}" for u in extra_users if u]
    publish(list(dict.fromkeys(topics)), event, task)


def publish_project(event: str, project: dict) -> None:
    publish([f"project:{project['id']}", "global"], event, project)


# ---------- tasks ----------


async def next_position(session: AsyncSession, project_id: str, status: str) -> float:
    top = await session.scalar(
        select(func.max(Task.position)).where(Task.project_id == project_id, Task.status == status)
    )
    return (top or 0.0) + POSITION_STEP


async def create_task(session: AsyncSession, project_id: str, **fields) -> dict:
    fields.setdefault("status", "backlog")
    if fields.get("position") is None:
        fields["position"] = await next_position(session, project_id, fields["status"])
    task = Task(project_id=project_id, **fields)
    session.add(task)
    await session.commit()
    data = to_dict(task)
    publish_task("task.created", data)
    return data


# ---------- matching ----------


def _norm(tags) -> set[str]:
    return {str(t).strip().lower() for t in tags or [] if str(t).strip()}


async def delegated_user_ids(session: AsyncSession, task_id: str) -> set[str]:
    rows = await session.scalars(
        select(BoardOffer.user_id).where(BoardOffer.task_id == task_id, BoardOffer.outcome == "delegated")
    )
    return set(rows.all())


async def rank_candidates(session: AsyncSession, task: Task, exclude: set[str] = frozenset()) -> list[dict]:
    """Users ranked by expertise overlap (desc), then open assigned tasks (asc), then name.

    Returns `[{user, overlap, open_tasks}]`. Users with zero overlap are still listed, after the matches.
    """
    users = (await session.scalars(select(User))).all()
    loads = dict(
        (
            await session.execute(
                select(Task.assignee_id, func.count())
                .where(Task.assignee_id.is_not(None), Task.status != "done")
                .group_by(Task.assignee_id)
            )
        ).all()
    )
    needed = _norm(task.required_expertise)
    ranked = [
        {"user": u, "overlap": len(needed & _norm(u.expertise)), "open_tasks": loads.get(u.id, 0)}
        for u in users
        if u.id not in exclude
    ]
    ranked.sort(key=lambda r: (-r["overlap"], r["open_tasks"], r["user"].name))
    return ranked


async def best_match(session: AsyncSession, task: Task, exclude: set[str] = frozenset()) -> User | None:
    ranked = await rank_candidates(session, task, exclude)
    return ranked[0]["user"] if ranked else None


# ---------- offers ----------


class OfferError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


async def offer_task(task_id: str, user_id: str | None = None, channels: list[str] | None = None) -> dict:
    """Offer a task to `user_id`, or to the best match. Returns `{task, decision}`.

    Users who delegated this task before are never picked (an explicit `user_id` among them is rejected).
    """
    async with db.SessionLocal() as session:
        task = await session.get(Task, task_id)
        if not task:
            raise OfferError(404, "Task not found")
        excluded = await delegated_user_ids(session, task_id)
        if user_id:
            user = await session.get(User, user_id)
            if not user:
                raise OfferError(404, "User not found")
            if user_id in excluded:
                raise OfferError(409, "That user already delegated this task")
        else:
            user = await best_match(session, task, excluded)
            if not user:
                raise OfferError(409, "Nobody left to offer this task to")
        project = await session.get(Project, task.project_id)
        previous_offeree = task.offered_to_id
        await _supersede_pending(session, task_id)
        task.offered_to_id = user.id
        offer = BoardOffer(task_id=task_id, user_id=user.id, decision_id="", channels=channels or [])
        session.add(offer)
        await session.commit()
        task_data = to_dict(task)
        needs = ", ".join(task.required_expertise or []) or "no specific expertise"
        question = (
            f'Can you take "{task.title}" ({project.name if project else "project"})? Needs: {needs}.'
        )  # the options are shown as buttons in the app and as a numbered list by the phone channel
    publish_task("task.updated", task_data, [previous_offeree])
    decision = await ask_user(
        user.id, "task_offer", question, ["accept", "delegate"], {"task_id": task_id}, channels
    )
    async with db.SessionLocal() as session:
        await session.execute(
            update(BoardOffer).where(BoardOffer.id == offer.id).values(decision_id=decision["id"])
        )
        await session.commit()
    return {"task": task_data, "decision": decision}


async def _supersede_pending(session: AsyncSession, task_id: str) -> None:
    """A new offer replaces any pending one: its decision expires so a late answer is ignored."""
    pending = (
        await session.scalars(
            select(BoardOffer).where(BoardOffer.task_id == task_id, BoardOffer.outcome == "pending")
        )
    ).all()
    for offer in pending:
        offer.outcome = "superseded"
        if offer.decision_id:
            decision = await session.get(Decision, offer.decision_id)
            if decision and decision.status == "pending":
                decision.status = "expired"


async def handle_task_offer_answer(decision: dict) -> None:
    """`on_answer("task_offer")`: accept assigns the task; delegate[:<user_id>] passes it on."""
    task_id = (decision.get("context") or {}).get("task_id")
    answer = (decision.get("answer") or "").strip()
    user_id = decision["user_id"]
    if not task_id:
        return
    async with db.SessionLocal() as session:
        offer = await session.scalar(
            select(BoardOffer).where(
                BoardOffer.task_id == task_id,
                or_(
                    BoardOffer.decision_id == decision["id"],
                    # answered before offer_task stored the decision id
                    (BoardOffer.decision_id == "") & (BoardOffer.user_id == user_id),
                ),
            )
        )
        task = await session.get(Task, task_id)
        if not task or (offer and offer.outcome != "pending") or task.offered_to_id != user_id:
            return  # stale answer to a superseded offer, or task gone
        kind, _, target = answer.partition(":")
        kind = kind.strip().lower()
        if kind in ACCEPT_ANSWERS:
            task.assignee_id, task.offered_to_id, task.status = user_id, None, "todo"
            if offer:
                offer.outcome = "accepted"
            await session.commit()
            publish_task("task.updated", to_dict(task))
            return
        if kind not in DELEGATE_ANSWERS:
            return  # unrecognised free text; leave the offer open
        if offer:
            offer.outcome = "delegated"
        else:
            session.add(
                BoardOffer(task_id=task_id, user_id=user_id, decision_id=decision["id"], outcome="delegated")
            )
        channels = offer.channels if offer else []
        await session.commit()
        excluded = await delegated_user_ids(session, task_id)
        target = target.strip()
        if not (target and target not in excluded and await session.get(User, target)):
            nxt = await best_match(session, task, excluded)
            target = nxt.id if nxt else None
        if not target:
            task.offered_to_id = None
            await session.commit()
            publish_task("task.updated", to_dict(task), [user_id])
            return
    await offer_task(task_id, target, channels)
