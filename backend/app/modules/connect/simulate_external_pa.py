"""Play an outside assistant (a dot or a Grok Bot) against a running backend.

Watches one PA inbox with a connection token and answers the way the setup instructions tell a real
assistant to: availability from a hard-coded list of free time, proposals by checking that list,
confirmations with "written". Questions for the owner are printed and left for a human.

    cd backend
    uv run python -m app.modules.connect.simulate_external_pa --base http://localhost:8020 --token wsp_...

Stop with Ctrl-C, or pass --seconds N to stop after N seconds.
"""

import argparse
import os
import time
from datetime import UTC, datetime, timedelta
from datetime import time as clock

import httpx

# The owner's "real" calendar, as far as this stand-in knows it: free on weekdays in these UTC hours.
FREE_HOURS_UTC = [(clock(13, 0), clock(14, 30)), (clock(15, 0), clock(17, 0))]


def free_between(start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    """The hard-coded free time, clipped to a window."""
    out = []
    day = start.astimezone(UTC).date()
    while day <= end.astimezone(UTC).date():
        if day.weekday() < 5:
            for begin, finish in FREE_HOURS_UTC:
                a = max(datetime.combine(day, begin, UTC), start)
                b = min(datetime.combine(day, finish, UTC), end)
                if a < b:
                    out.append((a, b))
        day += timedelta(days=1)
    return out


def answer(item: dict) -> dict | None:
    """The reply body for one inbox request, or None when there is nothing to send."""
    op, params = item["op"], item["params"]
    if op == "get_availability":
        window = datetime.fromisoformat(params["window_start"]), datetime.fromisoformat(params["window_end"])
        # Start and end only. Anything else in here would be rejected by the workspace.
        return {"free": [{"start": a.isoformat(), "end": b.isoformat()} for a, b in free_between(*window)]}
    if op == "propose":
        start, end = datetime.fromisoformat(params["start"]), datetime.fromisoformat(params["end"])
        fits = any(a <= start and end <= b for a, b in free_between(start - timedelta(days=1), end + timedelta(days=1)))
        return {"status": "accepted" if fits else "declined", "decided_by": "pa"}
    if op == "confirm":
        return {"written": True}  # a real assistant adds the meeting to the owner's calendar first
    return None  # notify needs no reply; task_offer and message wait for the human


def describe(item: dict) -> str:
    params = item["params"]
    if item["op"] == "get_availability":
        return f"free time wanted between {params['window_start']} and {params['window_end']}"
    if item["op"] in ("propose", "confirm"):
        return f"\"{params['title']}\" {params['start']} to {params['end']} (from {params['organizer']})"
    return params.get("text") or params.get("question") or ""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--base", default=os.environ.get("WORKSPACE_URL", "http://localhost:8000"))
    parser.add_argument("--token", default=os.environ.get("WORKSPACE_PA_TOKEN"), help="connection token (wsp_...)")
    parser.add_argument("--wait", type=int, default=25, help="long-poll seconds per call (0 to 25)")
    parser.add_argument("--seconds", type=float, default=0, help="stop after this many seconds (0 = run on)")
    args = parser.parse_args()
    if not args.token:
        parser.error("pass --token or set WORKSPACE_PA_TOKEN")

    deadline = time.monotonic() + args.seconds if args.seconds else None
    after = 0
    with httpx.Client(base_url=args.base.rstrip("/"), headers={"Authorization": f"Bearer {args.token}"},
                      timeout=args.wait + 15) as http:
        print(f"watching the inbox at {args.base} (long poll {args.wait} s)", flush=True)
        while deadline is None or time.monotonic() < deadline:
            wait = args.wait if deadline is None else max(0, min(args.wait, int(deadline - time.monotonic())))
            response = http.get("/api/connect/inbox", params={"after": after, "wait": wait})
            response.raise_for_status()
            for item in response.json():
                after = max(after, item["seq"])
                print(f"<- #{item['seq']} {item['op']}: {describe(item)}", flush=True)
                body = answer(item)
                if body is None:
                    continue
                sent = http.post(f"/api/connect/inbox/{item['id']}/reply", json=body)
                shown = f"{len(body['free'])} free intervals" if "free" in body else body
                print(f"-> #{item['seq']} {shown} (HTTP {sent.status_code})", flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
