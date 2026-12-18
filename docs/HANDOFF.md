# Taking over the UI

For the developer who continues the frontend. It says how to run it, where things are, which rules the code
follows, and what is and is not finished. Two documents hold the detail and are not repeated here:

- [`DESIGN.md`](DESIGN.md): the design system and every screen (tokens, shell, layouts, component map).
- [`CONTRACT.md`](CONTRACT.md): every API endpoint and event, per backend module.

[`frontend/README.md`](../frontend/README.md) is the day-to-day reference: the token table, the list of
building blocks and the conventions with code samples.

## Run it

From the repository root. The backend reads `.env` there (`cp .env.example .env`).

```sh
cd backend && DEV_MODE=true uv run uvicorn app.main:app --reload --port 8000
cd frontend && pnpm install && pnpm dev        # http://localhost:5173
```

On other ports: `VITE_API_URL=http://localhost:8010 pnpm dev --port 5180` and, for the backend,
`CORS_ORIGINS='["http://localhost:5180"]'`. Use a throwaway database with
`DATABASE_URL=sqlite+aiosqlite:///./scratch.db`.

Checks before you push: `cd backend && uv run pytest -q` and `cd frontend && pnpm build` (type check plus
production build). There are no frontend tests and no linter; `pnpm typecheck` is the only static check.

### Three ways to get data on screen

| Way | How | Good for |
|---|---|---|
| Mock mode | Add `?mock=1` to any URL. No backend needed. You are signed in as Mara; `?mock=0` (or the "Sample data" chip in the top bar) leaves. | Layout work, states that are hard to produce for real: a four-level tree with running agents, a hold to confirm, a team day with a free band, a room that negotiates on a timer. |
| Demo login | Backend with `DEV_MODE=true`. The sign-in page shows **Add sample team** while there are no users, then one button per sample person. | Everything that depends on real responses and live events. The sample team comes with a project, tasks, a task offer, two agent runs (one finished, one waiting on a question), manager notes and a scheduled meeting with its transcript. |
| Real account | **Create account** on the sign-in page, then the first-run setup. | The sign-up and setup flow, and an empty workspace. |

An existing database that was seeded before the runs and the meeting were added does not get them from the
button, which only shows with no users. Call the three seed endpoints yourself; they are idempotent:
`POST /api/dev/seed`, `POST /api/pa/seed` with `{}`, `POST /api/dev/seed/runs`.

### Dev mode

`DEV_MODE=true` lets a request name its user with a bare `X-User-Id` header, lists every account on the
sign-in page, signs in as any of them without a password, and opens the seed endpoints. It is for a
developer's own machine and for the backend tests. **Never set it on a server other people can reach**: with
it on, anyone can be anyone.

The seeded runs are marked `demo` on the run. They have agents and a log but no container and no agent loop:
they cannot be paused or messaged, Stop ends them, and answering the seeded question sets the run back to
running without anything actually running.

Do not press the phone test buttons in Settings → Notifications while testing: they send a real text or
place a real call.

## Where things are

```
frontend/src/
  App.tsx            the route table
  index.css          every design token; the only place colours, type sizes, radii and shadows are defined
  session.tsx        who is signed in, the current project
  api/               client.ts (every endpoint), types.ts (mirrors the contract), hooks.ts (query keys, shared hooks)
  live/              the one event stream (useLive) and applying an agent event to the cache
  lib/               time.ts (all date and time formatting), platform.ts (Ctrl or ⌘), utils.ts (cn)
  mock/              ?mock=1: fixtures.ts is the sample data, index.ts the fake API and its events
  components/ui/     shadcn components as the CLI installed them, adjusted once to the spec
  components/app/    the product's own building blocks; screens import from "@/components/app"
  shell/             sidebar, top bar, command palette, PA chat sheet, the caches the shell keeps live
  features/<name>/   one folder per screen; index.tsx exports its page (BoardPage, TaskPage, …)
```

Features: `home`, `inbox`, `calendar`, `board`, `task` (the agent tree, run log and inspector), `agents`,
`meetings`, `team`, `settings`, `auth` (sign in, sign up, first-run setup), `shared` (the public share link,
which reuses `task`), `dev` (`/dev/kit`).

`/dev/kit` (signed in, not in the navigation) shows every token and building block on one page. Look there
before building something; it probably exists.

## Rules the code follows

- **Tokens only.** No hex value, pixel font size or custom shadow in a component. Everything comes from
  `index.css` through Tailwind classes (`bg-subtle`, `text-foreground-secondary`, `type-page`, …).
- **Amber means "needs a human" and nothing else.** A waiting agent, a decision, an unconfirmed hold. Indigo
  (`brand`) is the one accent: selection, links, my events, running agents. Primary buttons are near-black.
- **Every page title is a `PageHeader`.** The page's main action goes into the top bar with `PageActions`;
  filters and toggles are children of the `PageHeader`.
- **Time goes through `lib/time`** (`formatTime`, `formatRange`, …): 24-hour, in the signed-in user's time
  zone. Never `toLocaleString` in a screen. Digits are mono; a label with words in it is wrapped in `Digits`
  so only its digits are.
- **Live updates come from the SSE hooks.** One `EventSource` per page. A screen subscribes with
  `useLive(topics, handler)` and writes the event into the TanStack Query cache; it does not refetch or poll.
  The shell already keeps the inbox, the active runs, my tasks and the people list current (`useShellLive`):
  read those caches, do not subscribe a second time.
- **One implementation of each control.** `SegmentedControl` for a switch between a few views or values,
  `DurationToggle` for a meeting length, `ChoiceCards` for radio cards, `PeoplePicker` for several people,
  `CandidatePicker` for one person for a task, `RequestMeetingDialog` for requesting a meeting,
  `DecisionActions` for answering a decision. Tabs are only for panels of content (the task inspector).
- **Counting agents.** `activeAgents(run)` in `api/hooks.ts` is the only definition: agents running or
  waiting in an active run. Where runs are meant, the text says runs (`agentsInRuns` gives "7 agents in 2 runs").
- **Keyboard hints** go through `shortcut("K")` from `lib/platform`, which shows Ctrl or ⌘.
- **Loading shows a `Skeleton`**, never empty-state copy. Empty-state copy is for data that has arrived and is empty.
- **Copy is plain sentences for users.** No module names, no developer wording.

## Add a screen

1. Create `features/<name>/index.tsx` exporting `<Name>Page`; add its route in `App.tsx` inside the
   `AppShell` route.
2. For the sidebar, add it to `NAV_ME` or `NAV_PROJECT` in `shell/nav.ts`. The command palette and the
   breadcrumb pick it up from there.
3. New endpoint: the function in `api/client.ts`, its types in `api/types.ts`, its query key in `keys`
   (`api/hooks.ts`), and a route in `mock/index.ts` with sample data in `mock/fixtures.ts`, so `?mock=1`
   keeps covering the whole app. Describe the endpoint in `CONTRACT.md`.
4. Start the page with `PageHeader`, give it `p-6` (or `h-full` for a split view), read with `useQuery`,
   show a `Skeleton` while loading and an `EmptyState` when empty or failed.
5. If it must stay live, `useLive` with the topics it needs and apply events to the cache.
6. Look at it at 1440×900 and 1920×1080 (the root font size goes up one step above 1800px), in mock mode and
   against a real backend.

## What has been checked, and how

Seen in a browser against the real backend (sample team, both screen sizes): sign-up with inline
validation, the first-run setup, demo sign-in, Home, Inbox, Board with the offer list, the task view of
the seeded waiting run (tree, log, inspector, a teammate's view of the question), a task without a run,
Agents, Meetings with the seeded scheduled meeting, the command palette and both dialogs it opens,
Settings → Personal assistant, a dead share link, and each page's loading state.

Seen only in mock mode: a tree with running agents (the pulse, the source legend, four levels), the
calendar's week and team views with the hold and the "everyone is free" band, a room waiting on its
timer.

Covered by backend tests, not by clicking: the share link's event stream withholding the container fields,
"Deploy again" removing the previous container, the demo seed being idempotent and surviving a restart.

Not exercised in the last pass at all: a real agent run (Docker and a model call), deploying, pausing and
messaging a run from the UI, a live meeting negotiation between PAs on the real backend, confirming a hold,
outside assistants (Dots, Grok) connecting, and SMS or calls. Nobody has looked at these since the UI was
polished, so check them first if something there seems off.

## Known open issues

- The calendar's now-line still runs through the text of *my own* events when it crosses them. A
  colleague's "Busy" label moves out of its way; my events do not.
- Near the now-badge an hour label is moved up or down by up to a line so both stay readable, so that one
  label is not exactly on its grid line.
- A person found in the command palette opens the Team page. There is no page per person.
- The tree's hover card lets the pointer through, so the node under it can be clicked. Its own text can
  therefore not be selected.
- The tree's depth control ("1 2 3 All") is a compact toggle of its own, not the `SegmentedControl`.
- A tree fits at 100% on a 1440px screen up to three levels with the inspector open; a fourth level zooms
  out to about 92%.
- Mock mode is anchored to Europe/Vienna working hours. Opened after about 16:45 Vienna time, the team view
  has no "everyone is free" band left today, and on a Friday the proposed go-live slot is the same afternoon.
- `RequestMeetingDialog` and `NewRoomDialog` are mounted once in the shell (for the palette) and again on
  the pages that have their own button. Harmless, but two instances.
- The backend has 15 `ruff` findings that predate this work.
- No frontend tests, no ESLint or Prettier setup. Formatting is by hand; follow the file you are in.

## Ideas that were not built

- Dark mode. The tokens are CSS variables and the `dark` variant is declared, but no dark values exist.
- Small screens. The layout is built for 1440px and up; there is no mobile layout.
- A page per person (their tasks, runs, working hours), which the palette and the avatars could link to.
- Recent items and a list of keyboard shortcuts in the command palette.
- Drag to reorder inside a board column. Cards move between columns only.
- An "add the sample data" action for a workspace that already has users.
