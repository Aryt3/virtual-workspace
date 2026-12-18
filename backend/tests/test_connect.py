# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
"""Outside assistants (dots, Grok Bot) working through the PA inbox. Everything runs offline."""

import json

from sqlalchemy import select
from test_pa_support import (  # noqa: F401  (client and offline are fixtures)
    at,
    calendar,
    client,
    finished,
    make_user,
    offline,
    start_meeting,
    trio,
)


async def connect(client, user: dict, kind: str | None = None, **config) -> dict:
    """Mark the user's PA as an outside product and give that product a token. Returns its auth headers."""
    if kind:
        res = await client.patch(f"/api/users/{user['id']}", json={"pa_kind": kind, "pa_config": config})
        assert res.status_code == 200, res.text
    res = await client.post("/api/connect/token", headers={"X-User-Id": user["id"]})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


# ---- token ------------------------------------------------------------------------------------------


async def test_token_is_shown_once_stored_hashed_rotated_and_revoked(client):
    from app.core.db import SessionLocal
    from app.modules.connect import auth
    from app.modules.connect.models import ConnectToken

    ben = (await trio(client))[1]
    me = {"X-User-Id": ben["id"]}
    assert (await client.post("/api/connect/token")).status_code == 401  # only a workspace user gets one
    assert (await client.get("/api/connect/token", headers=me)).json()["active"] is False
    created = (await client.post("/api/connect/token", headers=me)).json()
    token = created["token"]
    assert token.startswith("wsp_") and len(token) > 40 and created["active"] and created["hint"] == token[-4:]
    async with SessionLocal() as session:
        rows = (await session.scalars(select(ConnectToken))).all()
    assert len(rows) == 1 and token not in json.dumps([[r.user_id, r.token_hash, r.hint] for r in rows])
    status = (await client.get("/api/connect/token", headers=me)).json()
    assert status["active"] and "token" not in status
    assert (await auth.user_for_token(token)).id == ben["id"] and auth.connected(ben["id"])
    assert await auth.user_for_token("wsp_nope") is None and await auth.user_for_token(None) is None

    rotated = (await client.post("/api/connect/token", headers=me)).json()["token"]
    assert rotated != token and await auth.user_for_token(token) is None  # the old one is dead
    assert (await auth.user_for_token(rotated)).id == ben["id"]
    assert (await client.delete("/api/connect/token", headers=me)).json()["active"] is False
    assert await auth.user_for_token(rotated) is None and not auth.connected(ben["id"])
