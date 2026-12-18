# Virtual Workspace

A shared workspace where a team and their AI agents run client projects together: a Kanban board with
delegation, personal assistants that schedule meetings without sharing calendars, coding agents that run in
Docker with a live agent tree, and an SMS/call channel for questions that need a human.

- `backend/` FastAPI app. Shared core in `backend/app/core/`, one package per module in `backend/app/modules/`
  (`board`, `pa`, `execution`, `phone`). Module contract: [`docs/CONTRACT.md`](docs/CONTRACT.md).
- `frontend/` React + Vite + TypeScript. See [`frontend/README.md`](frontend/README.md), and
  [`docs/HANDOFF.md`](docs/HANDOFF.md) if you are taking over the UI.

## How people and agents work together

- **A personal assistant for everyone.** Each person has a PA: the built-in one, or their own outside
  assistant (Grok, a ChatGPT "dot", anything that speaks MCP) connected with a personal, revocable token.
- **A manager that cannot see your calendar.** The workspace manager coordinates the PAs but has no access to
  calendars or mail. To find a meeting slot it asks each PA, and each PA answers only with what its person
  allows. The agreed meeting, with title and talking points, lands in everyone's calendar.
- **A shared room.** Negotiations happen in a channel that the manager leads and every PA can read and write,
  so people can follow how a decision was reached.
- **One board, delegated by expertise.** Tasks live on a live Kanban board. A task is offered to the person
  whose expertise and open workload fit best; their PA asks them to accept or pass it on.
- **Agents you can watch.** Deploying a task starts coding agents in their own Docker container. The agent
  tree shows every agent a run spawned, including ones started by outside assistants, and can be shared by
  link.
- **Questions reach a human.** When an agent or the manager needs a decision it asks in the app, and during
  working hours by SMS or a phone call; the answer goes back to the agent that asked.
- **Everything live.** Board moves, agent progress, meeting negotiations and questions update for everyone
  as they happen.

## Configure

```sh
cp .env.example .env   # set ANTHROPIC_API_KEY; AGENTPHONE_* only if you want SMS/calls
```

## Run for development

Two terminals, from the repository root:

```sh
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd frontend && pnpm install && pnpm dev          # http://localhost:5173
```

The backend reads `.env` from the repository root. By default it uses SQLite (`backend/dev.db`); set
`DATABASE_URL` (for example `postgresql+asyncpg://user:pass@localhost:5432/workspace`) to use Postgres. Tables
are created at startup.

On other ports, point the two at each other: `VITE_API_URL=http://localhost:8010 pnpm dev --port 5180` for the
frontend, and `CORS_ORIGINS='["http://localhost:5180"]'` (a JSON list) in the backend's environment.

Agent runs need Docker on the machine running the backend. The first deploy builds the agent image
`workspace-agent-dev:1` from `backend/app/modules/execution/Dockerfile` (a few minutes, once).

Tests: `cd backend && uv run pytest -q`; frontend type check and build: `cd frontend && pnpm build`.

## Run with Docker Compose

```sh
docker compose up --build
```

Starts Postgres, the backend on http://localhost:8000 and the built frontend on http://localhost:3000.
Override the ports with `BACKEND_PORT` / `FRONTEND_PORT` (the frontend is rebuilt to call the right API URL).

- **Docker socket.** The backend container mounts `/var/run/docker.sock` and starts agent containers on the
  host's Docker. That gives it full control of the host's Docker daemon; only run it on a machine you trust it
  with.
- **Previews.** Each agent container publishes one preview port on the host. `EXECUTION_PREVIEW_BIND` is the
  host interface it binds to (default `127.0.0.1`, so previews are reachable only from this machine) and
  `EXECUTION_PREVIEW_HOST` is the host name written into preview links (default `localhost`). To let others
  open previews, set `EXECUTION_PREVIEW_BIND=0.0.0.0` and `EXECUTION_PREVIEW_HOST` to this machine's name.
- **Phone webhooks** need a public URL: set `PUBLIC_BASE_URL` and expose the backend.

Agent containers carry the label `workspace.execution=1`; stopping a run (or "Shut down preview" on a finished
one) removes its container. To check for leftovers: `docker ps -a --filter label=workspace.execution=1`.

## Demo walkthrough

1. **Team and board.** Open the app, click **Add sample team** (four people, the "Acme Customer Portal" project
   with six tasks, a seeded calendar for everyone, two sample agent runs, manager notes and a scheduled meeting) and pick a person. Open a second window as someone else
   and drag a card: it moves in both. **Plan from brief** turns a client brief into backlog tasks with a model
   call; they appear on every open board.
2. **Delegation.** On a card, the **…** menu offers the task to the best match or a named person (ranked by
   skills and current load). Switch user to that person: the offer waits in **Needs you**. **Accept**
   assigns it; **Delegate** passes it on.
3. **Meetings.** On **Meetings**, **Request a meeting** with two or three people.
   - *Brokered*: a temporary manager asks each person's PA privately; each lane shows what that PA was asked and
     what it answered (free time only, never event details) until the meeting is scheduled.
   - *Room*: the same conversation happens in a shared room everyone can read. A room opened for one meeting
     closes once it is scheduled, which with seeded calendars takes seconds. A standalone room (**New room**
     on the Meetings page) stays open: post in it as yourself and the manager and
     PAs react, and can schedule from there.
   - **What the manager remembers** collects each outcome. **My PA** answers questions about your own calendar
     and can set up meetings for you.
4. **Agents.** Open a task and **Deploy agents**. The lead agent works in a fresh container; the tree, log and
   preview update live. Try a goal that makes it delegate, for example a task titled *"Landing page: split into
   two sub-agents, one writes index.html, one writes style.css, then serve it"*, and use the **Depth** slider.
   **Tell the lead agent** redirects it (also after it finished); **Pause**, **Resume**, **Stop**. **Share**
   gives a read-only link that works without signing in and updates live.
5. **Settings.** **Team & settings** edits your skills, phone number, working hours and PA kind, and shows the
   phone connector's number and today's spend. The **Text me a test** / **Call me** buttons send a real SMS or
   call and cost money.
