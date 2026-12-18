from datetime import UTC, datetime, timedelta


async def test_team_availability_returns_merged_busy_time_only(client):
    ada = (await client.post("/api/users", json={"name": "Ada", "email": "a@example.com"})).json()
    ben = (await client.post("/api/users", json={"name": "Ben", "email": "b@example.com"})).json()
    day = (datetime.now(UTC) + timedelta(days=40)).replace(hour=9, minute=0, second=0, microsecond=0)

    def event(title, start_h, end_h):
        return {"title": title, "start": (day + timedelta(hours=start_h)).isoformat(),
                "end": (day + timedelta(hours=end_h)).isoformat(), "attendees": ["secret-guest"], "notes": "hush"}

    ben_auth = {"X-User-Id": ben["id"]}
    for body in (event("Secret merger talk", 0, 1), event("Dentist", 0.5, 2), event("Lunch", 4, 5)):
        assert (await client.post(f"/api/pa/calendar/{ben['id']}/events", json=body, headers=ben_auth)).status_code == 200

    res = await client.get(
        "/api/pa/availability",
        params={"user_ids": f"{ben['id']},{ada['id']}", "start": day.isoformat(), "end": (day + timedelta(days=1)).isoformat()},
        headers={"X-User-Id": ada["id"]},
    )
    assert res.status_code == 200, res.text
    busy = res.json()["busy"][ben["id"]]
    assert len(busy) == 2 and set(busy[0]) == {"start", "end"}  # overlapping events merged, nothing but times
    for secret in ("Secret", "Dentist", "Lunch", "secret-guest", "hush"):
        assert secret not in res.text
    # Ada still cannot read Ben's calendar itself.
    assert (await client.get(f"/api/pa/calendar/{ben['id']}", headers={"X-User-Id": ada["id"]})).status_code == 403
