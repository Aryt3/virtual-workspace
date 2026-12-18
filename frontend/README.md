# Virtual Workspace frontend

React 19, Vite, TypeScript, Tailwind 4, shadcn/ui (new-york, zinc), lucide. The design spec is `docs/DESIGN.md`; the API is `docs/CONTRACT.md`.

```sh
pnpm install
pnpm dev          # http://localhost:5173, talks to VITE_API_URL (default http://localhost:8000)
pnpm build        # typecheck + production build
pnpm typecheck
```

Vite allows one dev server per checkout. For a second backend, use another checkout or `vite build --outDir <dir>` and `vite preview --outDir <dir> --port <port>`.

- `/dev/kit` (signed in, not in the navigation) shows every token and shared building block. Check your screen against it.
- `?mock=1` on any URL runs the whole app on built-in sample data, signed in as Mara, with no backend. `?mock=0` leaves. It lives in `src/mock/`; its calendar is laid out on the current working week.

New here? Start with [`docs/HANDOFF.md`](../docs/HANDOFF.md): how to run it, what is verified, what is open.

## Folder map

```
src/
  main.tsx, App.tsx        providers and the route table
  index.css                all design tokens (the only place colours, radii, shadows, type are defined)
  session.tsx              who is signed in, the current project
  api/                     client.ts (every endpoint), types.ts (mirrors the contract), hooks.ts (query keys, shared hooks)
  live/                    the single event stream: useLive, applyNode
  lib/                     utils.ts (cn), time.ts (the date and time formatter), platform.ts (Ctrl or ⌘ in key hints)
  mock/                    ?mock=1 sample data and fake API
  components/ui/           shadcn components, as installed by the CLI
  components/app/          the product's own building blocks
  shell/                   sidebar, top bar, command palette, PA chat sheet
  features/
    auth/                  sign in, sign up, first-run setup
    home/  inbox/  calendar/
    board/  task/  agents/  meetings/  team/
    settings/
    shared/                the public share link; reuses features/task
    dev/                   /dev/kit
```

Each feature folder exports its page from `index.tsx` under a fixed name (`BoardPage`, `TaskPage`, ...) that `App.tsx` routes to. Put everything a screen needs inside its folder; split into more files freely.

- `components/ui/`, `components/app/`, `shell/`, `index.css`, `lib/` and `live/` are used by every screen. Change them deliberately and look at `/dev/kit` and a few screens afterwards.
- A new endpoint goes into `api/client.ts`, `api/types.ts`, `keys` in `api/hooks.ts` and `mock/`, so mock mode keeps covering the whole app.
- Add a missing shadcn component with `pnpm dlx shadcn@latest add <name>` and check the generated file imports `cn` from `@/lib/utils` (the CLI once wrote `from "cn"` here). Unused ones were removed; do not keep components nobody imports.

## Tokens

All in `src/index.css` as CSS variables, exposed to Tailwind. Never write a hex value, a pixel font size or a custom shadow in a component.

| Need | Use |
|---|---|
| Page and card surface, subtle fill, hover | `bg-background`, `bg-subtle` (#FAFAFA), `bg-accent` (#F4F4F5) |
| Text: primary, secondary, muted, placeholder | `text-foreground`, `text-foreground-secondary`, `text-muted-foreground`, `text-placeholder` |
| Edges | `border` (#E4E4E7 by default), `border-border-strong` on hover or emphasis |
| The one accent (indigo) | `text-brand`, `bg-brand`, `bg-brand-subtle`, `hover:bg-brand-hover` |
| Status colours | `text-status-running`, `bg-status-attention-subtle`, `border-status-failed-border`, ... (see the kit) |
| Type scale | `type-meta` 12/16 500, `type-small` 13/20, `type-body` 14/20, `type-title` 14/20 500, `type-section` 16/24 600, `type-page` 20/28 600, `type-display` 24/32 600; `text-13` for a bare 13px |
| Radius | `rounded-md` 6 (controls, badges), `rounded-lg` 8 (cards, nodes), `rounded-xl` 12 (dialogs, sheets), `rounded-full` (avatars, dots only) |
| Shadows | none on cards; `shadow-md` menus and popovers, `shadow-lg` dialogs, `shadow-lift` a dragged card |
| Dashed, hatching, dot grid | `border-dashed` (pending agent, proposed slot only), `bg-hatch` (private), `bg-hatch-busy` (a colleague's busy time), `bg-hatch-attention` (unconfirmed hold), `bg-dot-grid` (tree canvas) |
| Mono | `font-mono` for times, ids, logs (tabular figures are on by default there and in tables). A label with words in it ("Fri 18 Dec, 09:05") goes through `Digits`, which sets only its digits in mono |

Two names to know: shadcn's `accent` is the grey hover fill, not the brand colour, which is `brand`. Primary buttons are near-black (`bg-primary`), so indigo stays rare. No `font-bold`, no `uppercase`. Icons are lucide at 16px with `strokeWidth={1.5}`.

The shadcn components were adjusted once to the spec and should be used as they are: controls are 32px high (`size="sm"` 28px), cards have 12px padding and no shadow, dialogs have a 12px radius.

## Building blocks (`@/components/app`)

Import from `@/components/app`. Do not rebuild any of these inside a feature.

| Block | Use it for |
|---|---|
| `StatusBadge status` | The status of a run, agent, meeting or room with its label, once per object (header, table cell, list row). `label` overrides the text, e.g. `"Running · 12m"`. |
| `StatusDot status` | The same status where space is tight (tree node, board card, sidebar row). Running pulses. |
| `NeedsYouBadge` | The amber "Needs you" marker. Amber means waiting on a person and nothing else. |
| `nodeStatus(node)`, `statusInfo(status)` | A node's display status (a paused agent is `waiting` + `meta.activity === "Paused"`), and tone/label/icon when you draw a status yourself (tree node borders). |
| `UserAvatar user size pa` | A person; `pa` adds the bot badge for their PA. `user={null}` is the dashed empty circle. 20px in cards and rows, 24 in lists, 28 to 32 in headers. |
| `UserLabel user pa` | Avatar and name on one line; with `pa`: "Mara's PA" and a muted "for Mara". |
| `UserAvatarGroup users` | Overlapping participant avatars with "+N". Below 28px each shows one initial. |
| `SourceIcon source` | Where an agent comes from (docker, pa, dots, grok, platform), name in a tooltip. |
| `EmptyState icon title description action` | Empty lists and pages, and "could not load". One line, at most one more sentence, the primary action. Never developer copy. |
| `PageHeader title description meta` | The title row inside a page; children are right-aligned controls. |
| `PageActions`, `useBreadcrumb` | Talking to the top bar (see conventions). |
| `DecisionActions decision size` | Answering a decision anywhere: option buttons, Delegate as a combobox with the best match first, free text when there are no options. Optimistic. `size="default"` in a detail pane, `"sm"` in cards, toasts, popovers. |
| `DecisionContextLink`, `decisionKind`, `decisionContext` | The "Open task" / "Open meeting" link, and the icon and label of a decision kind. |
| `DecisionToaster`, `DecisionToast` | The live "decision arrived" toast. Already mounted in the shell; do not mount it again. It stays away from a decision that is already rendered in a `DecisionActions` on the page, and leaves when one mounts. |
| `RequestMeetingDialog open onOpenChange defaults` | The one "Request a meeting" dialog, self-contained. `defaults` prefill it: title, duration, participant ids, `from`/`to` day keys, mode, or `windowStart`/`windowEnd` for an exact window (the team calendar passes a dragged free band). |
| `PeoplePicker`, `FormField` | Picking several people by avatar, and a labelled field in a dialog form. |
| `CandidatePicker` | Picking one person for a task from the backend's ranking, with an auto row first. The inside of a popover: the board's "Offer to" and a decision's "Delegate" use it. |
| `SegmentedControl`, `DurationToggle` | The one segmented control for a switch between a few views or values (Day / Week, All / Active), and the meeting length built from it. Tabs are for panels of content only. |
| `Digits` | Wraps a formatted date or time so digits are mono and words are not. |
| `TagInput`, `TimeSelect`, `TimeZoneSelect`, `ChoiceCards` | Expertise tags, a time of day, a time zone, radio cards with one line each (optionally an icon, a note and a badge). There are no native date or time inputs in the product: pick days with the shadcn `Calendar` in a `Popover`. |
| `formatTime`, `formatDate`, `formatDateTime`, `formatRange`, `formatAgo`, `formatDuration`, `formatHours`, `dayKey`, `zoneLabel` | Every date and time on screen (see conventions). |

Loading states use the shadcn `Skeleton`. Short confirmations and errors after an action use `toast` from `sonner`.

## Conventions

**Page layout.** A page renders into the shell's scroll area. Give it the 24px gutter itself (`p-6`), or fill the area (`h-full`, own panes and scrolling) for list-detail and split views like the inbox. Spacing is on the 4px grid: 4, 8, 12, 16, 24, 32. List and table rows are 36px.

**Breadcrumb.** The top bar shows the section name by default. A page deeper than its section sets the trail:

```tsx
useBreadcrumb([{ label: "Board", to: "/board" }, { label: task.title }]);
```

**Page actions.** The page's main action (one primary button, maybe one secondary) goes in the top bar, left of "Ask PA":

```tsx
<PageActions>
  <Button onClick={...}>Plan from brief</Button>
</PageActions>
```

Controls that act on the content below (filters, view toggles, run controls next to a status) go in the page, as children of `PageHeader`. The task view's Deploy / Pause / Stop / Share row is spec'd as a header row in the page.

**Time.** Only through `@/lib/time` (re-exported from `@/components/app`): 24h, in the signed-in user's time zone, which the session sets. Pass a `tz` argument only to show a time in someone else's zone (the team calendar's column headers). Never call `toLocaleString` and friends in a screen. Wrap times in `<time dateTime={iso}>`, and the formatted string in `Digits` where the spec asks for mono.

**Data.** TanStack Query. Query keys live in `api/hooks.ts` (`keys`); add yours there. A page reads with `useQuery` and applies live events to the cache instead of refetching.

**Live updates.** There is one `EventSource` for the page. Subscribe with `useLive(topics, handler)` and apply the event to the query cache:

```tsx
useLive([`project:${projectId}`], (e) => {
  if (e.type === "task.updated" && e.data.project_id === projectId) applyTask(e.data);
});
```

Topics are `global`, `project:{id}`, `task:{id}`, `user:{id}`. Handlers receive every event the page is subscribed to, whatever the topic, so always filter on `e.data`. The shell already keeps these caches current for as long as you are signed in; read them, do not subscribe again:

- `useInbox(me.id)`: my pending decisions
- `useActiveRuns()`: all active runs; `keys.runs(me.id)`: mine
- `keys.userTasks(me.id)`: tasks assigned or offered to me
- `useUsers()` / `useUserMap()`: people, and `useMe()` for myself

The shell does not touch `keys.tasks(projectId)`: the board owns it because of its optimistic drag (the stale-echo guard in `features/board`).

**Session.** `useMe()` is the signed-in user, `useCurrentProject()` the selected project. After `PATCH /api/users/{id}` call `useSession().setMe(user)` so the session, the people list and the time zone follow. The token is sent as `Authorization: Bearer` on every request and as `?access_token=` on the event stream; any 401 signs the user out to `/sign-in`. `POST /api/auth/password` returns a new token: pass it on with `setToken` from `api/client.ts`, since the old one is revoked.

**Decisions.** Render `DecisionActions` wherever a decision can be answered (Home's "Needs you", the tree inspector, the calendar hold popover). Link to a decision with `/inbox/{decisionId}` and to a meeting with `/meetings?meeting={id}`.

**Ask PA.** The PA chat is the right-hand sheet in the shell (Ctrl/⌘ J). Screens do not embed their own.

**Keyboard hints.** Write them with `shortcut("K")` from `@/lib/platform`: "Ctrl K" on Linux and Windows, "⌘K" on a Mac.

**Counting agents.** `activeAgents(run)` and `agentsInRuns(runs)` in `api/hooks.ts` are the only definition (agents running or waiting in an active run). Do not count runs or tree nodes and call them agents.

**Loading.** While a query loads, show a `Skeleton`. Empty-state copy ("No meetings yet") is only for data that arrived empty.

**Copy.** Plain sentences for users. No module names, no "isn't running on this backend". A missing endpoint is an empty state.

## Notes per area

- **Shared page** (`/shared/:token`) has no login and uses only `/api/shared/{token}` (the view, with `people: [{id, name}]`), `/api/shared/{token}/events` (its own event stream, mounted as a nested `LiveProvider url=...`) and `/api/shared/{token}/log`. Do not call `/api/users`, `/api/tasks`, `/api/runs` or `/api/events/stream` there: they need a login outside dev mode. `useTaskLive` takes the shared loaders as its third argument.
- **Calendar.** `api.availability(userIds, start, end)` (`GET /api/pa/availability`) returns busy ranges only, `{start, end, busy: {userId: [{start, end}]}}`, for the team view. My own events come from `api.calendar` (`GET /api/pa/calendar/{me}`, owner only); an event's popover edits and deletes it (`api.patchCalendarEvent`, `api.deleteCalendarEvent`), except one a scheduled meeting wrote, which follows the meeting (409).
- **Settings.** `pa_config.reply_timeout_seconds` on a user is how long their outside assistant (dots or grok) may take to answer before the workspace answers for them (default 60); it belongs on the Personal assistant section next to the connection token. `pa_config.webhook_url` / `webhook_key` are the Grok routine trigger. Change password is `api.changePassword`. The phone test buttons send a real text or call and cost money: keep them behind a confirmation dialog and do not press them while testing.
- **Runs.** A run carries `agent_count` and `agent_counts` (per status, a paused agent under `paused`), kept current by `run.updated`: lists of runs read these and do not load trees. An agent reported from outside while a run is active joins that run (under its lead, with `meta.run_id`), so it is shown and counted with that run only. `preview_live` says the run's container is still up (the preview answers; a finished run's lead can still be messaged); `container_id` is not for the UI. A waiting agent's node has `meta.decision_id` and `meta.asked_user_id`: everyone sees the question, the asked user gets the answer buttons.
- **Task view.** `GET /api/tasks/{id}/run` answers `null` for a task that was never deployed. A run with `demo: true` comes from the demo seed: it has no container, so the header offers no Pause and the inspector no message box.
- **Command palette** (`shell/CommandPalette.tsx`). Lists `NAV_ALL`, the settings sections (`features/settings/sections.ts`), tasks, meetings, rooms and people, and opens the Request a meeting and New room dialogs, which the shell mounts for it. Matching is plain: every typed word must be in an item's `keywords`.
- **Meetings.** There is one "Request a meeting" dialog, `RequestMeetingDialog` in `@/components/app`. It opens the new meeting at `/meetings?meeting=<id>` on submit. A room has its own link, `/meetings?room=<id>`. A room-mode meeting carries `discussion` while the manager waits for people to weigh in (`api.meetingGoAhead` ends the wait). Log entries may carry typed `data` (free slots, the proposed slot, yes or no); a `confirming` meeting has the proposed slot in `slot_start`/`slot_end`.
- **First run.** `features/auth/Setup.tsx` exports `PA_KINDS` (labels and one-liners for the three assistants) for the settings cards. The setup form must fit 1440×900 without scrolling; `AuthLayout wide` is there for that.
