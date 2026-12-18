import os

os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.pool import StaticPool


@pytest.fixture
async def client():
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.core import db

    # One shared in-memory database per test.
    db.engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    db.SessionLocal.configure(bind=db.engine)
    from app.main import app

    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            yield c
    await db.engine.dispose()
