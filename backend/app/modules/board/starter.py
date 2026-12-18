"""A first project with familiar tasks, so a fresh workspace does not open on an empty board.

Unlike the demo seed this creates no people. It runs once, at startup, when STARTER_PROJECT is on and the
workspace has no project yet.
"""

from sqlalchemy import func, select

from app.core import db
from app.core.models import Project, to_dict

from . import service

STARTER_PROJECT = {
    "name": "Website relaunch",
    "client": "First client",
    "description": "Relaunch of the client's marketing site with a contact form, a small CMS and analytics.",
}

STARTER_TASKS = [
    ("Kick-off and requirements", "Collect goals, pages, content owners and the launch date from the client.", ["product"], "todo"),
    ("Set up repository and CI", "Repository, linting, tests on every push and a preview deployment.", ["devops"], "todo"),
    ("Design system and page templates", "Colours, type and components; templates for home, article and contact.", ["design", "frontend"], "backlog"),
    ("Landing page", "Responsive home page from the approved design.", ["frontend"], "backlog"),
    ("Contact form with spam protection", "Form, validation, e-mail delivery and a honeypot or captcha.", ["frontend", "backend"], "backlog"),
    ("User accounts and sign-in", "Editor accounts with password reset.", ["backend"], "backlog"),
    ("Content model and CMS", "Pages, articles and images editable by the client.", ["backend"], "backlog"),
    ("Analytics and cookie consent", "Privacy-friendly analytics and a consent banner.", ["frontend"], "backlog"),
    ("Accessibility and performance pass", "WCAG AA check and a Lighthouse score above 90.", ["frontend", "testing"], "backlog"),
    ("End-to-end tests", "Browser tests for navigation, the contact form and sign-in.", ["testing"], "backlog"),
    ("Production deployment and domain", "Hosting, HTTPS, redirects from the old site and monitoring.", ["devops"], "backlog"),
    ("Client handover and documentation", "Editor guide, credentials handover and a support plan.", ["product"], "backlog"),
]


async def ensure() -> bool:
    """Create the starter project if the workspace has none. Returns whether it did."""
    async with db.SessionLocal() as session:
        if await session.scalar(select(func.count()).select_from(Project)):
            return False
        project = Project(**STARTER_PROJECT)
        session.add(project)
        await session.commit()
        service.publish_project("project.created", to_dict(project))
        for title, description, tags, status in STARTER_TASKS:
            await service.create_task(
                session, project.id, title=title, description=description, required_expertise=tags, status=status
            )
    return True
