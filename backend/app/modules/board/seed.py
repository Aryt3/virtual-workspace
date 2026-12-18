"""Idempotent demo data so the frontend has something to show."""

from sqlalchemy import select

from app.core import db
from app.core.events import publish
from app.core.models import Project, Task, User, to_dict

from . import service

DEMO_USERS = [
    {"name": "Ada Lovelace", "email": "ada@demo.local", "expertise": ["python", "backend", "data", "ai"]},
    {"name": "Grace Hopper", "email": "grace@demo.local", "expertise": ["devops", "backend", "databases"]},
    {"name": "Alan Kay", "email": "alan@demo.local", "expertise": ["frontend", "react", "design", "ux"]},
    {"name": "Margaret Hamilton", "email": "margaret@demo.local", "expertise": ["testing", "qa", "python"]},
]

DEMO_PROJECT = {
    "name": "Acme Customer Portal",
    "client": "Acme Corp",
    "description": "Self-service portal where Acme customers track orders and open support tickets.",
}

DEMO_TASKS = [
    (
        "Design portal wireframes",
        "Low-fi wireframes for login, order list and ticket form.",
        ["design", "ux"],
        "done",
    ),
    (
        "Set up CI and staging",
        "Pipeline that runs tests and deploys main to staging.",
        ["devops"],
        "in_progress",
    ),
    (
        "Orders API",
        "REST endpoints for listing and viewing orders, backed by Postgres.",
        ["backend", "python"],
        "todo",
    ),
    (
        "Order list UI",
        "React page listing a customer's orders with status badges.",
        ["frontend", "react"],
        "backlog",
    ),
    (
        "Support ticket form",
        "Form to open a ticket with attachments; validation and success state.",
        ["frontend", "backend"],
        "backlog",
    ),
    (
        "End-to-end tests",
        "Playwright tests for login, orders and ticket creation.",
        ["testing", "qa"],
        "backlog",
    ),
]


async def seed() -> dict:
    async with db.SessionLocal() as session:
        users = []
        for spec in DEMO_USERS:
            user = await session.scalar(select(User).where(User.email == spec["email"]))
            if not user:
                user = User(**spec)
                session.add(user)
                await session.commit()
                publish("global", "user.created", to_dict(user))
            users.append(user)
        by_tag = {u.email: u for u in users}

        project = await session.scalar(select(Project).where(Project.name == DEMO_PROJECT["name"]))
        if not project:
            project = Project(**DEMO_PROJECT)
            session.add(project)
            await session.commit()
            service.publish_project("project.created", to_dict(project))
            owners = {"done": "alan@demo.local", "in_progress": "grace@demo.local", "todo": "ada@demo.local"}
            for title, description, tags, status in DEMO_TASKS:
                owner = by_tag.get(owners.get(status, ""))
                await service.create_task(
                    session,
                    project.id,
                    title=title,
                    description=description,
                    required_expertise=tags,
                    status=status,
                    assignee_id=owner.id if owner else None,
                )
        tasks = (
            await session.scalars(select(Task).where(Task.project_id == project.id).order_by(Task.position))
        ).all()
        return {
            "users": [to_dict(u) for u in users],
            "project": to_dict(project),
            "tasks": [to_dict(t) for t in tasks],
        }
