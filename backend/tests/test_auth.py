import pytest

from app.core.config import settings


@pytest.fixture
def prod(monkeypatch):
    monkeypatch.setattr(settings, "dev_mode", False)


async def signup(client, username="ada", password="correct horse"):
    res = await client.post("/api/auth/signup", json={"username": username, "password": password, "name": "Ada"})
    assert res.status_code == 200, res.text
    return res.json()


async def test_signup_login_and_me(client, prod):
    account = await signup(client)
    assert "password_hash" not in account["user"] and account["user"]["username"] == "ada"
    login = await client.post("/api/auth/login", json={"username": "ADA", "password": "correct horse"})
    token = login.json()["token"]
    me = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.json()["id"] == account["user"]["id"]
    assert (await client.get("/api/users", headers={"Authorization": f"Bearer {token}"})).status_code == 200
    assert "password_hash" not in (await client.get("/api/users", headers={"Authorization": f"Bearer {token}"})).text


async def test_rejects_bad_input_and_duplicates(client, prod):
    await signup(client)
    for body in (
        {"username": "ada", "password": "another long one", "name": "Dup"},
        {"username": "x", "password": "long enough pw", "name": "Short"},
        {"username": "grace", "password": "short", "name": "Weak"},
    ):
        assert (await client.post("/api/auth/signup", json=body)).status_code in (409, 422)
    assert (await client.post("/api/auth/login", json={"username": "ada", "password": "nope"})).status_code == 401


async def test_api_requires_login_outside_dev_mode(client, prod):
    account = await signup(client)
    assert (await client.get("/api/users")).status_code == 401
    # A bare X-User-Id is not believed.
    assert (await client.get("/api/auth/me", headers={"X-User-Id": account["user"]["id"]})).status_code == 401
    assert (await client.get("/api/users", headers={"X-User-Id": account["user"]["id"]})).status_code == 401
    assert (await client.get("/api/health")).status_code == 200
    assert (await client.post("/api/dev/seed")).status_code == 404
    assert (await client.post("/api/auth/dev-login", json={"user_id": account["user"]["id"]})).status_code == 404
    # EventSource cannot set headers, so the token may come as a query parameter.
    assert (await client.get(f"/api/decisions?access_token={account['token']}")).status_code == 200


async def test_only_own_profile_is_editable(client, prod):
    ada, grace = await signup(client, "ada"), await signup(client, "grace")
    auth = {"Authorization": f"Bearer {ada['token']}"}
    assert (await client.patch(f"/api/users/{ada['user']['id']}", json={"expertise": ["python"]}, headers=auth)).status_code == 200
    assert (await client.patch(f"/api/users/{grace['user']['id']}", json={"name": "Hacked"}, headers=auth)).status_code == 403


async def test_change_password_and_logout(client, prod):
    account = await signup(client)
    auth = {"Authorization": f"Bearer {account['token']}"}
    changed = await client.post(
        "/api/auth/password", json={"current_password": "correct horse", "new_password": "battery staple"}, headers=auth
    )
    assert changed.status_code == 200
    assert (await client.get("/api/auth/me", headers=auth)).status_code == 401  # old session is gone
    fresh = {"Authorization": f"Bearer {changed.json()['token']}"}
    assert (await client.post("/api/auth/logout", headers=fresh)).status_code == 200
    assert (await client.get("/api/auth/me", headers=fresh)).status_code == 401
    assert (await client.post("/api/auth/login", json={"username": "ada", "password": "battery staple"})).status_code == 200


async def test_login_locks_after_repeated_failures(client, prod):
    await signup(client, "locky")
    for _ in range(5):
        assert (await client.post("/api/auth/login", json={"username": "locky", "password": "wrong"})).status_code == 401
    assert (await client.post("/api/auth/login", json={"username": "locky", "password": "correct horse"})).status_code == 429


async def test_dev_mode_keeps_header_auth_and_demo_login(client):
    user = (await client.post("/api/users", json={"name": "Demo", "email": "demo@example.com"})).json()
    assert (await client.get("/api/auth/me", headers={"X-User-Id": user["id"]})).json()["id"] == user["id"]
    config = (await client.get("/api/auth/config")).json()
    assert config["dev_mode"] and config["demo_users"][0]["id"] == user["id"]
    token = (await client.post("/api/auth/dev-login", json={"user_id": user["id"]})).json()["token"]
    assert (await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})).status_code == 200


async def test_share_link_works_without_login_and_hides_contact_details(client, prod):
    from app.core.db import SessionLocal
    from app.core.models import Project, Task

    account = await signup(client)
    auth = {"Authorization": f"Bearer {account['token']}"}
    await client.patch(f"/api/users/{account['user']['id']}", json={"phone_number": "+440000000000"}, headers=auth)
    async with SessionLocal() as session:
        project = Project(name="P")
        session.add(project)
        await session.flush()
        task = Task(project_id=project.id, title="T", assignee_id=account["user"]["id"])
        session.add(task)
        await session.commit()
        task_id = task.id
    token = (await client.post(f"/api/tasks/{task_id}/share", headers=auth)).json()["token"]
    shared = await client.get(f"/api/shared/{token}")
    assert shared.status_code == 200
    assert shared.json()["people"] == [{"id": account["user"]["id"], "name": "Ada"}]
    assert "+440000000000" not in shared.text and "@" not in shared.text
    assert (await client.get(f"/api/shared/{token}/log")).json() == []
    assert (await client.get("/api/shared/nope/log")).status_code == 404


async def test_signup_needs_the_invite_code_when_one_is_set(client, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "signup_code", "let-me-in")
    assert (await client.get("/api/auth/config")).json()["invite_required"] is True
    body = {"username": "newbie", "password": "correct horse battery", "name": "New Person"}
    assert (await client.post("/api/auth/signup", json=body)).status_code == 403
    assert (await client.post("/api/auth/signup", json={**body, "invite_code": "wrong"})).status_code == 403
    assert (await client.post("/api/auth/signup", json={**body, "invite_code": "let-me-in"})).status_code == 200
