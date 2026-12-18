# Virtual Workspace

**A virtual cooperation layer for personal AI assistants.** One shared workspace where a team and their AI
agents run a client project together, with no terminal needed. Compatible with OpenAI dots and Grok Bot.

- **Demo video (2 min):** https://aryt3.dev/grok-build/grok-showcase.mp4
- **Live app:** https://vm.aryt3.dev (sign-up is by invite code)
- **Stack:** FastAPI, SQLAlchemy, Postgres, server-sent events, React 19, Vite, TypeScript, Tailwind, Docker, MCP

## What it does

Every team member has a personal assistant (PA): the built-in one, or their own Grok Bot or OpenAI dot. A
central manager agent coordinates those assistants. It schedules meetings, hands out tasks by expertise, starts
coding agents, and reaches a human by app, SMS or phone call when a decision is theirs to make.

```mermaid
flowchart LR
  subgraph PAs[Personal assistants]
    B[Built-in assistant]
    G[Grok Bot]
    D[OpenAI dot]
  end
  subgraph VW[Virtual Workspace]
    M[Manager agent<br/>no calendar or mail access]
    R[Shared room]
    K[Board · Calendar · Decisions]
  end
  B -- in-app --> VW
  G -- MCP + personal token --> VW
  D -- MCP + personal token --> VW
  VW --> UI[Team in the browser<br/>live updates]
  VW --> A[Coding agents<br/>lead + sub-agents in Docker]
  VW --> P[Phone and SMS]
```

## Agent capability

- **Multi-agent orchestration.** Deploying a task starts a lead agent that plans, then delegates separable
  parts to sub-agents with `spawn_agent`. Sub-agents run in parallel and can spawn their own, up to 4 levels
  deep and 24 agents per run. Code: [`execution/runner.py`](backend/app/modules/execution/runner.py).
- **Sandboxed execution.** Each run gets its own Docker container with shell, file tools and a live preview
  port. Code: [`execution/sandbox.py`](backend/app/modules/execution/sandbox.py).
- **Agent-to-agent negotiation.** The manager asks every PA for free time, proposes a slot, collects answers
  and books it, either privately per PA or in a shared room. Code:
  [`pa/manager.py`](backend/app/modules/pa/manager.py).
- **Human in the loop.** Any agent can pause on a question. It is delivered in the app, and during working
  hours by SMS or phone call; the answer resumes the agent. Code: [`core/decisions.py`](backend/app/core/decisions.py),
  [`phone/`](backend/app/modules/phone).
- **Bring your own assistant over MCP.** An MCP server at `/mcp` exposes 12 tools (inbox, availability and
  proposal replies, rooms, task matching, decisions, agent reporting) so an outside assistant acts as one
  person's PA. Code: [`connect/mcp_server.py`](backend/app/modules/connect/mcp_server.py).
- **Agent observability.** Every agent is a node in a live tree: platform agents, Docker agents, PAs, and
  agents reported by outside assistants. Runs can be paused, resumed, stopped, messaged and shared by link.
- **Resilience.** If an outside assistant does not answer in time, the workspace answers from its own copy of
  the calendar and notes it in the meeting log, so scheduling never hangs. Code:
  [`pa/adapters.py`](backend/app/modules/pa/adapters.py).

## Usefulness and impact

- **Scheduling without sharing calendars.** The manager has no calendar or mail access by construction. It
  only learns what each PA chooses to share: free time, never event details.
- **Delegation by expertise.** Tasks are offered to the person whose skills and open workload fit best; their
  PA asks them to accept or pass it on.
- **One place for people and agents.** Live Kanban board, Google-Calendar-style week view, inbox of open
  questions, agent tree, team page. Everything updates in real time for everyone.
- **No terminal.** A non-technical project lead can deploy coding agents, watch them work, answer their
  questions and open the preview from the browser.
- **Deployable today.** Username and password accounts, invite-only sign-up, per-user revocable tokens stored
  as hashes, a production Compose file and nginx site. 143 backend tests pass.

## Grok in the product

- **Grok Bot as a first-class PA.** A person picks "Grok Bot" as their assistant in Settings, creates a token,
  and pastes the generated connector instructions into Grok. From then on Grok answers the manager for them.
- **Grok joins the shared room** with the manager and the other assistants, and can chat with the manager.
- **Agents Grok spawns appear in the workspace's agent tree** through `report_agent`, attached to the active
  run and stopped with it.
- **Optional webhook nudge** tells Grok to check its inbox right away instead of polling.

## Built with Grok Build

- The `design/workspace-polish` branch was built with Grok Build and merged into `main`. It reworked the
  agent workspace, the task page with its run history, calendar and task triage, touch handling on the board,
  and the personal "Needs you" alerts.
- Grok Build iterated against the running app and the existing API contract in
  [`docs/CONTRACT.md`](docs/CONTRACT.md), so the frontend changes landed without backend changes.

## Creativity

- A structural privacy boundary instead of a policy: the coordinating agent cannot see private data at all.
- Assistants from different vendors negotiating with each other in one room that humans can read.
- A phone call as an agent tool: the manager can ring a person and act on the spoken answer.
- A depth slider on the agent tree, so a run with many agents stays readable.

## Repository map

- `backend/` FastAPI app. Shared core in `backend/app/core/`, one package per module in `backend/app/modules/`:
  `board` (Kanban, delegation), `pa` (assistants, manager, scheduling), `execution` (agent runs),
  `phone` (SMS and calls), `connect` (MCP server and tokens). Module contract: [`docs/CONTRACT.md`](docs/CONTRACT.md).
- `frontend/` React + Vite + TypeScript. See [`frontend/README.md`](frontend/README.md),
  [`docs/DESIGN.md`](docs/DESIGN.md) and [`docs/HANDOFF.md`](docs/HANDOFF.md).
- `deploy/` production nginx site and notes; `docker-compose.prod.yml` is the production stack.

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
