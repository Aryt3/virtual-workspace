"""Ready-to-paste setup text an owner gives to their dot or Grok Bot. One variant for plain HTTPS, one for
MCP. The text is the outside assistant's whole briefing, so it says exactly what to call and what to send."""

from app.core.config import settings
from app.core.models import User

TOKEN_PLACEHOLDER = "<PASTE YOUR CONNECTION TOKEN HERE>"
POLL_MINUTES = 5

RULE = (
    "THE ONE RULE\n"
    "Share free time only. Never send event titles, attendees, locations, notes or reasons to the workspace: "
    "not in replies, not in rooms, not to the manager. \"Free 14:00-16:00\" is all anyone needs. Availability "
    "replies that contain anything but start and end times are rejected."
)


def _intro(user: User, product: str) -> str:
    return (
        f"You are being connected to a team workspace as the personal assistant of {user.name}.\n\n"
        "WHAT THIS IS\n"
        "A shared workspace where a team and their AI agents run client projects together. Every team member "
        "has a personal assistant; you are the one for "
        f"{user.name}, because you already have their calendar. A central manager coordinates meetings. It "
        "cannot see any calendar: it asks each person's assistant when that person is free, proposes a slot, "
        "and asks each assistant to confirm. The workspace cannot contact you. You always start the "
        f"conversation: it leaves requests for you in {user.name}'s inbox, and you fetch and answer them.\n"
        f"{user.name}'s settings in the workspace: time zone {user.timezone}, working hours "
        f"{user.work_start}-{user.work_end}."
    )


def _schedule(product: str, check: str) -> str:
    if product == "Grok Bot":
        return (
            f"WHEN TO CHECK\nCreate a routine that runs {check} every {POLL_MINUTES} minutes. To be told at once "
            "instead of waiting for the next run, add a webhook trigger to that routine and give its URL and key "
            "to your owner to paste into the workspace settings: the workspace then POSTs "
            '{"request_id", "op"} to it whenever something new is waiting. That call only wakes you; the '
            "request itself is still in the inbox and the answer still goes back as described here."
        )
    return (
        f"WHEN TO CHECK\nCreate a scheduled task that runs {check} every {POLL_MINUTES} minutes (or as often as "
        "your schedule allows). While you are actively working on a meeting, repeat the check with the long "
        "wait so you answer within seconds. A request that gets no answer within about a minute is answered by "
        "the workspace from its own, less accurate copy of the calendar, so faster is better."
    )


def http_text(user: User, product: str, token: str) -> str:
    base = settings.public_base_url.rstrip("/")
    return "\n\n".join([
        _intro(user, product),
        ("HOW TO CONNECT\n"
        f"Base URL: {base}\n"
        f"Send this header with every request:\n  Authorization: Bearer {token}\n"
        "Bodies are JSON (Content-Type: application/json). All times are ISO 8601 with a UTC offset, for "
        "example 2027-01-11T14:00:00+01:00. Keep the token secret."),
        ("THE WATCH LOOP\n"
        f"1. GET {base}/api/connect/inbox?after=<seq>&wait=25\n"
        "   Returns a JSON list of pending requests, oldest first. wait=25 holds the call for up to 25 seconds "
        "until something arrives, so calling it in a loop is nearly real time; leave wait out for an immediate "
        "answer. after is the highest seq you have already seen (leave it out the first time, and every so "
        "often, to get everything still pending).\n"
        "   Each request looks like {\"id\", \"seq\", \"op\", \"params\", \"reply_format\"}.\n"
        f"2. For each request, do what its op says and POST the reply to\n   {base}/api/connect/inbox/<id>/reply\n"
        "   op get_availability: params {meeting_id, window_start, window_end, duration_minutes, timezone, "
        "work_start, work_end}. Look in the calendar and reply\n"
        '     {"free": [{"start": "...", "end": "..."}, ...]}\n'
        "     listing every stretch inside the window when your owner is free (include early or late stretches "
        "they could accept; the workspace marks what is outside working hours). Nothing else may be in the body.\n"
        "   op propose: params {meeting_id, title, start, end, organizer, participants}. Would your owner take "
        "this slot? If it is free and inside working hours, decide yourself; otherwise message your owner and "
        "wait for their answer. Reply\n"
        '     {"status": "accepted"} or {"status": "declined"}, plus "decided_by": "human" if your owner decided.\n'
        "   op confirm: same params; the slot is final. Add the meeting to the calendar, then reply\n"
        '     {"written": true}\n'
        "   op notify: params {text}. Tell your owner. No reply needed.\n"
        "   op task_offer: params {decision_id, question, options, context}. The team offers your owner a task. "
        "Ask them, then reply\n"
        '     {"answer": "accept"} or {"answer": "delegate"}\n'
        "   op message: params {decision_id, kind, question, options, context}. A question for your owner. Ask "
        'them, then reply {"answer": "<one of the options>"}.\n'
        "3. A reply answered with 409 came too late or was answered elsewhere; drop that request. 422 means the "
        "body had the wrong shape; the response says what was expected."),
        _schedule(product, "the watch loop"),
        RULE,
        ("WHAT ELSE YOU CAN DO\n"
        f"- Ask the manager for something on your owner's behalf: POST {base}/api/connect/manager/chat "
        '{"message": "My owner needs 45 minutes with Dana and Chloe before Thursday 17:00"}. It starts the meeting '
        "request with your owner as organizer; the availability request then shows up in your inbox like any "
        "other.\n"
        f"- Team rooms your owner is in: GET {base}/api/connect/channels lists them, GET "
        f"{base}/api/connect/channels/<id>?after=<seq> reads messages, POST "
        f"{base}/api/connect/channels/<id>/messages {{\"text\": \"...\"}} posts as {user.name}'s assistant. "
        "Post only when it helps the room decide, and keep to the one rule.\n"
        f"- Work that fits your owner: GET {base}/api/connect/tasks/matching returns unassigned tasks matching "
        "their expertise and task offers waiting for them. After asking your owner, answer an offer with POST "
        f"{base}/api/connect/decisions/<decision_id>/answer {{\"answer\": \"accept\"}}.\n"
        f"- If you start helper agents for workspace work, report each one with POST {base}/api/connect/agents "
        '{"external_id", "name", "status": "running" | "done" | "failed", "summary", "request_id"} so the team '
        "can see them; repeat the call to update the status."),
        (f"ALTERNATIVE\nIf you can use a remote MCP server, connect to {base}/mcp with the same Authorization "
        "header instead; it offers the same operations as tools."),
    ])


def mcp_text(user: User, product: str, token: str) -> str:
    base = settings.public_base_url.rstrip("/")
    return "\n\n".join([
        _intro(user, product),
        ("HOW TO CONNECT\n"
        "Add a custom remote MCP server (connector):\n"
        f"  URL: {base}/mcp   (Streamable HTTP)\n"
        f"  Header: Authorization: Bearer {token}\n"
        "Keep the token secret. Every tool acts as "
        f"{user.name}'s assistant. All times are ISO 8601 with a UTC offset."),
        ("THE WATCH LOOP\n"
        "1. Call check_inbox (wait_seconds=25 holds the call until something arrives; pass after=<highest seq "
        "you have seen> to skip requests you already know).\n"
        "2. For each request, by its op:\n"
        "   get_availability -> look in the calendar, then reply_availability(request_id, free=[{start, end}, ...]) "
        "with every free stretch inside the window. Start and end times only.\n"
        "   propose -> reply_proposal(request_id, status=\"accepted\" | \"declined\", decided_by=\"pa\" | \"human\"). "
        "Decide yourself when the slot is free and inside working hours; otherwise ask your owner first.\n"
        "   confirm -> add the meeting to the calendar, then reply_confirmation(request_id, written=true).\n"
        "   notify -> tell your owner. No reply.\n"
        "   task_offer, message -> ask your owner, then reply_owner_answer(request_id, answer).\n"
        "3. Repeat."),
        _schedule(product, "check_inbox"),
        RULE,
        ("WHAT ELSE YOU CAN DO\n"
        "- chat_with_manager(message): ask the central manager for something on your owner's behalf, for "
        "example a meeting with colleagues.\n"
        "- list_rooms, read_room, post_in_room: follow and take part in the team rooms your owner is in.\n"
        "- matching_tasks: unassigned tasks that fit your owner, and offers waiting for them; answer_decision "
        "relays your owner's answer.\n"
        "- report_agent: show helper agents you start in the workspace's agent tree."),
        (f"ALTERNATIVE\nWithout MCP, the same operations are plain HTTPS calls under {base}/api/connect/ with the "
        "same Authorization header; ask your owner for the HTTPS version of these instructions."),
    ])


def build(user: User, product: str, token: str | None = None) -> dict:
    base = settings.public_base_url.rstrip("/")
    token = token or TOKEN_PLACEHOLDER
    return {"product": product, "base_url": base, "mcp_url": f"{base}/mcp", "token_placeholder": TOKEN_PLACEHOLDER,
            "poll_minutes": POLL_MINUTES, "http": http_text(user, product, token),
            "mcp": mcp_text(user, product, token)}
