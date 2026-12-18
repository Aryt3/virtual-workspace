# Module contract

Shared workspace where a team and their AI agents run a client project together. Backend and frontend are separate apps.

## Layout

```
backend/app/core/        shared: config, db, models, events (SSE), users, decisions, agent_tree, llm
backend/app/modules/X/   one package per module; main.py auto-loads `router` and `startup()` from its __init__.py
backend/tests/           pytest; `cd backend && uv run pytest -q`
frontend/                React + Vite + TypeScript
```

Rules for parallel work:

- A module edits only its own `backend/app/modules/<name>/` and `backend/tests/test_<name>*.py`. Do not edit `core/`, `main.py` or another module. If core is missing something, work around it inside your module and say so in your final report.
- New dependencies: add with `uv add` (the only shared file you may touch is `pyproject.toml`/`uv.lock`).
- Module-private tables go in `modules/<name>/models.py`, subclass `app.core.db.Base`, and are imported from the module's `__init__.py` so `create_all` sees them. Prefix table names with the module name.
- Modules never import each other. They cooperate through the shared tables, `core.events.publish`, `core.decisions` and `core.agent_tree`.
- Auth is the `X-User-Id` header (`core.users.current_user`).
- Models: `settings.model_default` (`claude-opus-5-5`) for routine work, `settings.model_heavy` (`claude-mythos-5-2`) for hard reasoning. Use `core.llm.anthropic_client()`. Thinking is always on for both; never send `budget_tokens`, `temperature`, or forced `tool_choice`.

## Core (exists)

- Tables in `core/models.py`: `User`, `Project`, `Task`, `AgentNode`, `Decision`. `to_dict(obj)` is the JSON shape the API returns. Datetimes are ISO 8601 with a UTC offset.
- `GET /api/events/stream?topics=project:ID,user:ID` — SSE. Each message: `event: <type>`, `data: {"type","topic","data"}`. Topics: `global`, `project:{id}`, `task:{id}`, `user:{id}`.
- `GET/POST /api/users`, `PATCH /api/users/{id}` (includes `phone_number`, `work_start`, `work_end`, `pa_kind`).
- Decisions (a question for a human): `ask_user(user_id, kind, question, options, context, channels)`, `wait_for_answer(id, timeout)`, `answer_decision(id, answer, via)`, `on_answer(kind, handler)`, `register_channel(name, fn)`. HTTP: `GET /api/decisions?user_id=&status=`, `POST /api/decisions/{id}/answer {answer}`. Events `decision.requested`, `decision.answered` on `user:{id}` and `global`.
- Agent tree: `upsert_node(node_id=None, **fields)` creates/updates an `AgentNode` and publishes `agent_node.upserted` on `task:{id}`, `project:{id}`, `global`.

## Module: board

Kanban and delegation. Publishes every change on `project:{id}` and `global` so boards update live.

- `GET/POST /api/projects`, `GET /api/projects/{id}`
- `GET/POST /api/projects/{id}/tasks`, `GET /api/tasks/{id}`, `PATCH /api/tasks/{id}` (title, description, status, position, assignee_id, required_expertise), `DELETE /api/tasks/{id}`
- `GET /api/users/{id}/tasks` — tasks assigned or offered to the user
- `POST /api/projects/{id}/plan {brief}` — project manager agent turns a brief into tasks; returns them
- `GET /api/tasks/{id}/candidates` → `[{user, overlap, open_tasks, delegated}]`, best match first
- `POST /api/tasks/{id}/offer {user_id?, channels?}` → `{task, decision}` — without `user_id`, pick the best expertise match. Sets `offered_to_id`, creates a `task_offer` decision with options `["accept","delegate"]` and context `{task_id}`.
  - answer `accept` → `assignee_id` = user, status `todo`, `offered_to_id` cleared
  - answer `delegate` or `delegate:<user_id>` → re-offer to that user, or the next best match
- `POST /api/dev/seed` — idempotent demo users, project and tasks (the frontend then calls `POST /api/pa/seed` for calendars)
- Events: `project.created`, `task.created`, `task.updated`, `task.deleted` (data = task/project dict), on `project:{id}`, `task:{id}`, `global` and `user:{id}` of the assignee and offeree

## Module: pa

Personal assistants and meeting scheduling. The manager agent has no calendar tools; it can only ask each PA, and a PA returns free slots only, never event details.

- PA adapter interface (`get_availability`, `propose`, `confirm`, `notify`) with a `builtin` implementation and inbox-backed `dots` / `grok` adapters (see Module: connect), chosen by `User.pa_kind`.
- `GET /api/pa/calendar/{user_id}?start=&end=` — owner only (`X-User-Id` must match), `POST /api/pa/calendar/{user_id}/events`
- `POST /api/pa/meetings {title, duration_minutes, participant_ids, window_start, window_end, project_id?}` — starts a temporary manager; returns the meeting immediately, work continues in the background
- `GET /api/pa/meetings?project_id=`, `GET /api/pa/meetings/{id}` — `{id, title, status, slot_start, slot_end, participant_ids, project_id, organizer_id, mode, channel_id, summary, log:[{from,to,text,at,kind}], ...}`; status is `collecting | confirming | scheduled | failed`; while `confirming`, `slot_start`/`slot_end` are the slot currently proposed (a hold, not yet booked), and they are `null` again if the meeting fails
  - `from` / `to` are display labels: `"Temporary manager"`, `"All PAs"`, `"Project manager"` or `"<name>'s PA"`; `kind` is `request | availability | proposal | reply | confirm | note | summary`
  - A log entry may carry `data`, the same statement in typed form: `availability` → `{user_id, slots: [{start, end, preferred}]}`; `proposal` and `confirm` → `{slot: {start, end}}`; `reply` → `{user_id, accepted, decided_by: "pa"|"human"|"timeout"}`; a PA's `note` → `{user_id}`. Built from the typed PA replies only.
- `POST /api/pa/chat {message, project_id?}` → `{reply, meeting_ids, tools_used, at}` — talk to your own PA; it can start a meeting request
- `POST /api/pa/seed {demo_users?}` — seeded calendars for every user without one
- `GET /api/projects/{id}/memory` — the permanent manager's memory entries `[{id, kind, text, created_at}]`
- Events: `meeting.updated` (data = meeting dict) on `project:{id}`, `user:{id}` of each participant, `global`
- Shared channels: a second coordination mode where nothing is brokered. The manager coordinates, but every participating PA (and its human) reads and posts in one room. PAs still decide what to reveal about their owner (free slots, never event details).
  - `POST /api/pa/channels {title, topic, participant_ids, project_id?}`, `GET /api/pa/channels?project_id=&user_id=`
  - `GET /api/pa/channels/{id}` → `{id, title, topic, status, participant_ids, project_id, meeting_id, summary, created_at, messages:[{id, channel_id, from_kind: "manager"|"pa"|"human", from_user_id, text, at}]}`; status is `open | resolved`. The list and `channel.updated` events carry the same fields without `messages`.
  - `POST /api/pa/channels/{id}/messages {text}` — a human posts as themselves (`X-User-Id`); PAs and the manager then react
  - `POST /api/pa/meetings` accepts `mode: "brokered" | "channel"` (default `brokered`); `channel` runs the scheduling as a conversation in a new channel and sets `channel_id` on the meeting
  - Events: `channel.message` (data = message dict + `channel_id`) and `channel.updated` on `user:{id}` of each participant, `project:{id}`, `global`
  - Room-mode meetings wait for the people before the first proposal: once every PA has posted free time, the manager says so in the room and waits `PA_ROOM_WINDOW_SECONDS` (env, default 20; 0 skips the wait). While it waits the meeting carries `discussion: {until, seconds, ready_user_ids}` (else `null`), published with `meeting.updated`. The wait ends when the time is up, when every participant has posted in the room, or on `POST /api/pa/meetings/{id}/go-ahead` (participants and the organizer; returns the meeting; a no-op when nothing is waiting).
- Decision kind `meeting_confirm`, options `["confirm","decline"]`, context `{meeting_id}`
- Records the temporary manager and each PA it talks to as `AgentNode`s (`source="pa"`)

## Module: execution

Runs coding agents for a task in local Docker containers and exposes the agent tree.

- `POST /api/tasks/{id}/deploy` → run dict `{id, task_id, project_id, user_id, status, preview_url, root_node_id, error, created_at, updated_at, finished_at, ...}`; status is `starting | running | waiting | paused | done | failed | stopped`. A done run keeps its container (and preview) until `stop`, and `message` picks it up again.
- `GET /api/runs?user_id=&active=true`, `GET /api/runs/{id}`, `GET /api/tasks/{id}/run`
- `POST /api/runs/{id}/pause | resume | stop`, `POST /api/runs/{id}/message {text}` (redirect the agent)
- `GET /api/runs/{id}/log?after=` — `[{seq, node_id, kind, text, at}]`; `kind` is `system | user | thinking | message | tool_call | tool_result | error`
- `GET /api/tasks/{id}/tree?depth=N` → `{nodes: [AgentNode dict + "depth"]}`, all sources
- `POST /api/agent-nodes/ingest {source, external_id, parent_external_id?, task_id?, project_id?, name, role?, goal?, summary?, status}` — lets Dots, Grok or any outside agent report its own spawned agents into the tree
- `POST /api/tasks/{id}/share` → `{token}`; `GET /api/shared/{token}` → `{task, run, nodes}` without auth
- Events: `run.updated` on `task:{id}`, `user:{id}`, `global`; `run.log` (log entry + `run_id`) on `task:{id}`; `agent_node.upserted` via core; `task.updated` when a run moves its task
- Nodes have no paused status: while a run is paused its agents are `waiting` with `meta.activity == "Paused"`. Docker nodes carry `meta.run_id`.
- Auth: deploy, pause/resume/stop/message and share need `X-User-Id`; reads (runs, log, tree, `/shared/{token}`) and the event stream do not
- When an agent needs input: `ask_user(..., kind="agent_blocked", context={run_id, node_id})` and feed the answer back

## Module: phone

AgentPhone connector. Account has one UK number and about $24 credit, so every outbound action is counted against a daily cap.

- Registers decision channels `sms` and `call`. Both respect the user's working hours; outside them the decision stays in-app only.
- `POST /api/phone/webhook` — AgentPhone events, HMAC verified; an inbound SMS or call answer resolves the user's pending decision
- `GET /api/phone/status` → `{number, number_id, agent_id, spent_today_usd, daily_cap_usd, remaining_today_usd, enabled, webhook_signed, prices_usd: {sms_segment, call_minute}}`
- `POST /api/phone/test {user_id, mode: "sms"|"call"}`
- Settings come from `core.config.settings.agentphone_*`

## Module: connect

Outside personal assistants (ChatGPT dots, Grok Bot) as PAs. Such a product cannot be pushed to, so it always initiates: every PA has an inbox here that the outside assistant watches. This module is the transport behind the pa module's `dots` and `grok` adapters, so it is the one exception to "modules never import each other": it imports from `pa` (adapters hook, chat loop, channels) and calls the execution module's ingest function. `pa` does not import it; without this module external PAs answer from the local calendar.

- For the owner (`X-User-Id`):
  - `POST /api/connect/token` creates or rotates the user's connection token → `{token, active, hint, created_at, last_used_at}`; the token is returned once and only its hash is stored. `GET /api/connect/token` → status without the token. `DELETE /api/connect/token` revokes.
  - `GET /api/connect/instructions?kind=dots|grok` → `{kind, product, base_url, mcp_url, token_placeholder, token, http, mcp}`; `http` and `mcp` are ready-to-paste setup texts for the assistant (base URL from `settings.public_base_url`).
- For the outside assistant (`Authorization: Bearer <token>`; every call acts strictly as that user's PA, anything belonging to someone else answers 404):
  - `GET /api/connect/inbox?after=<seq>&wait=<seconds>` → pending items `[{id, seq, op, params, status, reply_format, created_at}]`, oldest first. `wait` long-polls up to 25 s. `seq` only grows.
  - `POST /api/connect/inbox/{id}/reply`, body by `op`, unknown fields rejected (422); 409 when the item is already answered or expired:
    - `get_availability` (params `{meeting_id, window_start, window_end, duration_minutes, timezone, work_start, work_end}`) → `{"free": [{"start", "end"}]}` or the bare list; ISO datetimes with offsets and nothing else
    - `propose` (params `{meeting_id, title, start, end, organizer, participants}`) → `{"status": "accepted"|"declined", "decided_by": "pa"|"human"}`
    - `confirm` (same params) → `{"written": bool}`
    - `notify` (params `{text}`) → no reply; marked answered when fetched
    - `task_offer`, `message` (params `{decision_id, kind, question, options, context}`) → `{"answer"}`; these mirror the owner's pending decisions and answering one answers the decision with `via` = `dots`/`grok`
  - Item status is `pending | answered | expired`. An unanswered `get_availability`/`propose` expires when the adapter stops waiting; `confirm` and `notify` stay pending for a late assistant (24 h).
  - `POST /api/connect/manager/chat {message}` → `{reply, meeting_ids, tools_used}`: the PA talks to the central manager for its owner; a meeting it asks for is requested with the owner as organizer.
  - `GET /api/connect/channels`, `GET /api/connect/channels/{id}?after=<seq>` (messages carry `seq`, `from`, `mine`), `POST /api/connect/channels/{id}/messages {text}`: rooms the owner participates in; posts are `from_kind: "pa"`.
  - `GET /api/connect/tasks/matching` → `{expertise, matching: [task + matching_expertise], offers: [{decision_id, question, options, task}]}`; `POST /api/connect/decisions/{id}/answer {answer}`.
  - `POST /api/connect/agents {external_id, name, status, role?, goal?, summary?, parent_external_id?, request_id?, task_id?, project_id?}`: same logic as `/api/agent-nodes/ingest` with `source` and owner forced from the token; ids are namespaced per owner.
- MCP: the same operations as tools over Streamable HTTP at `/mcp` (same bearer token, stateless): `check_inbox`, `reply_availability`, `reply_proposal`, `reply_confirmation`, `reply_owner_answer`, `chat_with_manager`, `list_rooms`, `read_room`, `post_in_room`, `matching_tasks`, `answer_decision`, `report_agent`.
- pa adapters: a `dots`/`grok` user with a token gets each PA operation queued in the inbox; the adapter waits `adapters.EXTERNAL_TIMEOUT` (60 s) for the reply. Without a token, or on timeout, it answers like the built-in PA from the workspace calendar and writes a `note` entry in the meeting log (posted by the PA in channel mode). The workspace calendar always gets the scheduled meeting as well. For `grok`, `pa_config.webhook_url` + `webhook_key` trigger a best-effort `POST {request_id, op}` with `Authorization: Bearer <key>` after each queued request.
- Agent tree: in a meeting, a connected external PA's node has `source` = `dots`/`grok` and its status follows the request (`waiting` while queued, `running` once fetched or answered). Outside meetings each external PA has one standing node (`external_id` = `{user_id}:pa`).
- Simulator: `uv run python -m app.modules.connect.simulate_external_pa --base URL --token wsp_...` plays an outside assistant with hard-coded free time.

## Frontend

Talks to `VITE_API_URL` (default `http://localhost:8000`). One `EventSource` per page on the topics it shows; apply events to local state instead of refetching.
