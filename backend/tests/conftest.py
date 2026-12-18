import os

os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["DEV_MODE"] = "true"  # module tests identify users with X-User-Id; test_auth covers real logins

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool


@pytest.fixture
async def client(tmp_path):
    """App on a fresh file database, one connection per session like production.

    A shared in-memory connection lets one session's rollback discard another's uncommitted write,
    which breaks any module that runs background tasks.
    """
    from app.core import db

    db.engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'test.db'}", poolclass=NullPool, connect_args={"timeout": 30}
    )
    db.SessionLocal.configure(bind=db.engine)
    from app.main import app

    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            yield c
    await db.engine.dispose()
