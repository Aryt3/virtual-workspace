"""Project manager agent: turns a client brief into 4-10 board tasks."""

from pydantic import BaseModel
from sqlalchemy import select

from app.core import db
from app.core.agent_tree import upsert_node
from app.core.config import settings
from app.core.llm import anthropic_client
from app.core.models import Project, User

from . import service

MIN_TASKS, MAX_TASKS = 4, 10


class PlannedTask(BaseModel):
    title: str
    description: str
    required_expertise: list[str]


class Plan(BaseModel):
    summary: str
    tasks: list[PlannedTask]


SYSTEM = """You are the project manager for a small software consultancy. You turn a client's brief into \
a short, concrete work breakdown for the team's Kanban board.

Rules:
- Produce between {min} and {max} tasks. Each task is one deliverable a single person can own.
- Titles are short imperatives (max ~8 words). Descriptions are 1-3 sentences with clear acceptance criteria.
- `required_expertise` uses ONLY tags from this vocabulary (the team's actual skills): {vocab}.
  Pick the 1-3 most relevant tags per task.
- Order tasks roughly in the sequence they should be done.
- `summary` is one sentence describing the plan."""


async def call_llm(brief: str, project: dict, vocab: list[str]) -> Plan:
    """The single LLM call. Tests replace this."""
    response = await anthropic_client().messages.parse(
        model=settings.model_default,
        max_tokens=16000,
        system=SYSTEM.format(
            min=MIN_TASKS, max=MAX_TASKS, vocab=", ".join(vocab) or "(none; use short tags)"
        ),
        messages=[
            {
                "role": "user",
                "content": (
                    f"Project: {project['name']}\nClient: {project.get('client') or '-'}\n"
                    f"Project description: {project.get('description') or '-'}\n\nClient brief:\n{brief}"
                ),
            }
        ],
        output_format=Plan,
    )
    if response.parsed_output is None:
        raise RuntimeError(f"Planner returned no structured output (stop_reason={response.stop_reason})")
    return response.parsed_output


def _clean_tags(tags: list[str], vocab: list[str]) -> list[str]:
    if not vocab:
        return [t.strip().lower() for t in tags if t.strip()]
    lookup = {v.lower(): v for v in vocab}
    out = [lookup[t.strip().lower()] for t in tags if t.strip().lower() in lookup]
    return list(dict.fromkeys(out))


async def plan_project(project_id: str, brief: str) -> list[dict]:
    async with db.SessionLocal() as session:
        project = await session.get(Project, project_id)
        if not project:
            raise LookupError("Project not found")
        project_data = {"name": project.name, "client": project.client, "description": project.description}
        vocab = sorted({t for u in (await session.scalars(select(User))).all() for t in (u.expertise or [])})

    node = await upsert_node(
        source="platform",
        project_id=project_id,
        name="Project manager",
        role="planner",
        goal=f"Break the client brief into {MIN_TASKS}-{MAX_TASKS} tasks: {brief[:500]}",
        status="running",
    )
    try:
        plan = await call_llm(brief, project_data, vocab)
    except Exception as exc:
        await upsert_node(node["id"], status="failed", summary=f"Planning failed: {exc}")
        raise

    created = []
    async with db.SessionLocal() as session:
        for item in plan.tasks[:MAX_TASKS]:
            created.append(
                await service.create_task(
                    session,
                    project_id,
                    title=item.title.strip(),
                    description=item.description.strip(),
                    required_expertise=_clean_tags(item.required_expertise, vocab),
                )
            )
    await upsert_node(
        node["id"],
        status="done",
        summary=f"{plan.summary} Created {len(created)} tasks.",
        meta={"task_ids": [t["id"] for t in created]},
    )
    return created
