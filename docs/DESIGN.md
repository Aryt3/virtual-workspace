# Virtual Workspace design system

Slick, modern, minimal, practical. Reference points: Linear, Vercel dashboard, Notion Calendar. Restraint is the rule: neutral surfaces, one accent, colour only where it carries meaning.

## Stack

- Tailwind 4, shadcn/ui (new-york style, zinc base) on Radix, `lucide-react` icons. Use shadcn components as shipped; do not hand-roll a control shadcn already has.
- Fonts: Geist (UI) and Geist Mono (times, ids, logs) via `@fontsource-variable/geist` and `@fontsource-variable/geist-mono`. Tabular figures on anything numeric. In a label that mixes words and digits ("Fri 18 Dec, 09:05") only the digits are mono: wrap the formatted string in `Digits`.
- Calendar: `@ilamy/calendar` (MIT, Tailwind 4 + shadcn tokens, resource columns for people side by side). Its README notes a timezone gap around DST; the team spans Vienna and London, so test that first. Fall back to a hand-built time grid if it does not hold up.
- Keep: TanStack Query, the single SSE hook (`live/useLive.tsx`, `live/applyNode.ts`), `api/client.ts`, `api/types.ts`, `api/hooks.ts`, dnd-kit board behaviour, xyflow + dagre, optimistic decision answers, mock mode (`?mock=1`).
- Light theme only for now. All colours as shadcn CSS variables so dark is a later token change.

## Tokens

Type scale (px / line-height / weight). No 700, no uppercase labels.

| Use | Size |
|---|---|
| Meta, badges, timestamps | 12/16, 500 |
| Secondary text, table cells, node summaries | 13/20, 400 |
| Body, inputs, buttons, card titles | 14/20, 400 or 500 |
| Section titles | 16/24, 600 |
| Page titles | 20/28, 600 |
| Home headline numbers only | 24/32, 600 |

Root font size 112.5% above 1800px wide (projectors).

Spacing: 4px grid; use 4, 8, 12, 16, 24, 32. Card padding 12, panel padding 16, page gutter 24, control height 32 (28 small), list and table rows 36.

Radius: 6 controls and badges, 8 cards and nodes, 12 dialogs and sheets. Full only for avatars and dots.

Borders and shadows: 1px `#E4E4E7` on every surface edge, `#D4D4D8` on hover or emphasis. No shadows on cards. Popovers and menus `0 4px 16px rgb(0 0 0 / 0.08)`; dialogs `0 16px 48px rgb(0 0 0 / 0.16)`. A dashed border means exactly: pending agent, or proposed slot. Hatching means exactly: private / busy.

Neutrals: page and cards `#FFFFFF`; sidebar and subtle fills `#FAFAFA`; hover `#F4F4F5`; border `#E4E4E7`; strong border `#D4D4D8`; placeholder `#A1A1AA`; muted text `#71717A`; secondary text `#52525B`; primary text `#18181B`.

Accent: indigo `#4F46E5` (hover `#4338CA`, subtle fill `#EEF2FF`) for focus rings, selection, links, the current-time line, my calendar events, running agents. Primary buttons are `#18181B` with white text, so the accent stays rare.

Status (always icon or shape plus colour, never colour alone):

| Status | Foreground | Fill / border |
|---|---|---|
| Running | `#4F46E5` | `#EEF2FF` |
| Needs a human | `#D97706` (text `#92400E`) | `#FFFBEB` / `#FDE68A` |
| Done | `#16A34A` | `#F0FDF4` |
| Failed | `#DC2626` | `#FEF2F2` / `#FECACA` |
| Pending | `#A1A1AA` | dashed border |
| Paused / stopped | `#71717A` | none |

Amber means one thing everywhere: waiting on a person.

Icons: lucide, 16px at 1.5 stroke (20px in the sidebar). One monochrome icon per agent source (docker, pa, dots, grok, platform) with the name in a tooltip.

Motion: 150ms ease-out on overlays and hover. Keep the animated dash on edges into running agents. Respect reduced motion.

Dates and times: one formatter, 24h, in the user's time zone. No native datetime inputs.

## App shell

Sidebar, 240px, light (`#FAFAFA`), collapsible to a 48px icon rail:

- Top: project switcher (client / project), then search / ⌘K.
- Me: Home, Inbox (count badge, amber above zero), Calendar.
- Project: Board, Agents (count of running agents), Meetings, Team.
- Running now: up to five active runs (status dot, task title, "needs you" marker), linking to the task.
- Footer: user menu (avatar, name; Settings, Sign out), small Live dot.

Top bar, 48px: breadcrumb left; page actions right, plus "Ask PA", which opens the PA chat as a right-hand sheet from anywhere (⌘J). No tabs, no logo in the bar.

Signed-out: sign in and sign up (username, password, name), then a short first-run setup (expertise, time zone, working hours, PA kind). In dev mode the sign-in page also lists demo accounts for one-click login (`GET /api/auth/config`). Product name: Virtual Workspace.

Never show developer copy to users ("module isn't running"). Empty states: centred icon, one line, the primary action. Skeletons while loading.

## Screens

**Home ("Today")**, the landing screen, readable in ten seconds. Header: client and project, teammates' avatars, "N agents running". Three columns: *Needs you* (decisions, answerable inline); *Agents at work* (a card per active run with a mini status strip and the lead's current line); *Today* (my schedule including proposed holds, then "What the manager knows", the memory entries).

**Board.** Columns have no background: name (13/500), count (muted), "+" on hover for every column, fixed 280px wide, horizontal scroll if needed. Cards white, 1px border, 8 radius, 12 padding, 8 gap; hover darkens the border. Card: title 14/500, two lines max; one metadata row with a status dot and "4 agents" when a run is live, an amber "Needs you" badge when an agent is asking, at most two muted text tags, a 20px assignee avatar on the right (dashed empty circle when unassigned). "Offered to Mara" is a small amber-outline badge. Card menu is a dropdown (Open, Offer to…, Assign, Delete); Offer opens the backend-ranked candidates as a searchable combobox with Auto-match first. Clicking a card opens the task. "Plan from brief" is a dialog. Keep the drag behaviour; add a slight lift on the drag overlay.

**Task / agent execution view** (the showpiece). Header row: title, status badge, assignee, run chip ("Running · 12m"), actions Deploy (primary), Pause, Stop, Share. Below: a horizontal resizable split, tree canvas about two thirds (68%), inspector about one third (min 380px). The sidebar collapses to the rail on this route.

- Tree: left-to-right tidy layout (32px between levels, so three levels fit at 100% on a 1440px screen), fit-view with minimum zoom 0.8, pan beyond that. Dot grid `#E4E4E7`. Zoom controls bottom-left.
- Node, 220x72, white, 1px border, 8 radius. Line 1: status indicator, name 14/500, source icon right. Line 2: the "now" summary, 13px muted, one line. Goal lives in the inspector and a hover card. Status shown once.
- Node states: running = accent border and an accent dot with a visible pulse; needs input = amber border, amber fill, "Needs you" badge (the only filled node); failed = red dot and border; done = green check, name in secondary text (never faded by opacity: it must stay readable at 80% zoom); pending = dashed border, grey dot; paused/stopped = grey icon.
- Edges: 1.5px `#D4D4D8` smooth-step, rounded corners; only edges into running nodes are accent with the animated dash.
- Depth: toggle group "1 · 2 · 3 · All" in the canvas toolbar, plus a chevron per node to collapse its subtree; keep the "+3" pill on collapsed nodes.
- Status counts are clickable chips that pan to the matching node. A small legend next to the zoom controls counts the agents per source (Docker, Dots, Grok, PA).
- Inspector, nothing selected: tabs Activity (log), Preview (iframe at panel width, open in new tab), Details. "Message the lead agent" composer pinned at the bottom.
- Inspector, node selected: name, source, status, role; Goal and Now in full; that agent's log; if it is waiting, the decision with answer buttons right there.
- Empty: centred icon, "No agents yet", one sentence, Deploy.
- Shared page: the same split view, no sidebar, no controls, no login.

**Agents.** A table of all runs in the project: task, owner, status, agent count, started.

**Inbox.** List-detail. Row: kind icon (task offer, agent blocked, meeting), question, context link, age. Detail: full question, context, actions. Keep inline answer, delegate sub-flow (as a combobox, best match first) and free-text answer as they behave now. Items are white with a 2px amber left rule and an amber dot. New decisions also arrive as a toast with inline actions. Empty: "Nothing needs you. Agents will ask here."

**Meetings and PA rooms.** One list (title, status badge, slot, participant avatars, Brokered or Room badge) with detail on the right. Detail header: three-step indicator (Collecting → Confirming → Scheduled), slot, participants.

- Brokered, left two-thirds: one compact timeline, no bubbles. Row: 20px avatar, name 13/500, time 12px mono muted, text 14px. A manager request appears once ("asked Mara's PA and Jonas's PA"). Free ranges render as chips ("Tue 22 · 10:00–11:00"). The final booked row gets a green check. A PA that did not answer in time shows as a muted note.
- Brokered, right third: "Who knows what". Manager card: "No calendar access". One card per PA with a lock: "Shared: 3 free ranges. Kept private: event names, people, places".
- Room: a plain chat, rows as above. A PA is its owner's avatar with a small bot badge and "for Mara" in muted text; humans have plain avatars. Composer pinned. Button to create a standalone room.
- Request a meeting is a dialog: title; duration toggle group (15/30/45/60); participants as avatar multi-select; window as a date-range picker; mode as two radio cards with one line each. On submit, open the new meeting's detail so it negotiates live in view.

**Calendar** (`/calendar`, views "My week" and "Team", switched with the segmented control). Header: Today, previous/next, range label, Day/Week toggle, "Request a meeting".

- My week: time grid 07:00–20:00, hours outside my working hours tinted, accent current-time line. My own events in full detail as accent-tinted blocks with a 2px accent left bar; click opens a popover.
- Meetings on my week: scheduled = solid accent block with participant avatars; confirming = amber dashed outline with hatched amber fill, "Hold · awaiting confirmation", popover with Confirm / Decline (the `meeting_confirm` decision) and a link to the transcript; collecting = a chip in the all-day row spanning the search window.
- Team (default Day, one column per person, me first): my column shows my real events; each colleague's column shows only flat hatched zinc blocks labelled "Busy", not clickable, tooltip "Only Tomasz's PA can see the details". Column header: avatar, name, lock icon, working hours in that person's time zone; hours outside them shaded per person. Bands where everyone is free get a faint accent tint; dragging across one opens "Request a meeting" prefilled.
- One line under the header: "Calendars stay with their owner's PA. You see free and busy only."
- Backend: team view needs a busy-only route (e.g. `GET /api/pa/availability?user_ids=&start=&end=`) that can never return event details.

**Team.** Table: person, expertise, working hours and time zone, PA kind, open tasks, running agents.

**Settings** (personal), left sub-nav: Profile, Working hours, Personal assistant, Notifications, Account (change password). Personal assistant: three cards (Built-in, Dots, Grok) with a Connected / Not connected badge and one line on what it shares ("Shares free slots only"); the outside-assistant token and paste-in instructions live here. Notifications: phone number, a progress bar for today's spend against the cap, test buttons behind a confirmation dialog that says a real text or call will be sent.

## shadcn component map

- Shell: Sidebar, Breadcrumb, DropdownMenu, Command (⌘K), Sonner, Tooltip, Sheet (PA chat).
- Board: Card, Badge, Avatar, DropdownMenu, Popover + Command, Dialog, Skeleton.
- Task view: Resizable, Tabs, ToggleGroup, HoverCard, ScrollArea, Textarea, AlertDialog (Stop).
- Inbox: Badge, Button, Popover + Command, Input.
- Meetings: Dialog, ToggleGroup, RadioGroup, Calendar + Popover (date range).
- One segmented control (`SegmentedControl` in `components/app`, an outline ToggleGroup, grey fill on the selected value) for every switch between a few views or values: Day/Week, My week/Team, All/Active, HTTPS/MCP, the meeting duration (`DurationToggle`). Tabs are only for panels of content (the task inspector).
- Settings: Input, Select, Switch, RadioGroup cards, Progress, AlertDialog, Table.
