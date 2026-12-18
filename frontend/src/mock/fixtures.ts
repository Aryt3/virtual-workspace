// DEV-ONLY sample data for ?mock=1. Deterministic so two windows start from the same state.
import type {
  AgentNode,
  CalendarEvent,
  Channel,
  Decision,
  Meeting,
  MemoryEntry,
  PhoneStatus,
  Project,
  Run,
  RunLogEntry,
  Task,
  TaskStatus,
  User,
} from "../api/types";
import { addDays, atZone, parseHHMM, today, weekdayOf, weekStart, zoned } from "../features/calendar/zone";

// Runs, logs and decisions hang off a point six hours before the current hour, so a run reads "Running · 6h"
// whenever the sample data is opened, and two windows opened in the same hour agree.
const T0 = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 6 * 3_600_000;
export const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

// ---- the sample week ------------------------------------------------------------------------------------
// Calendars, meetings and busy time are placed on Monday to Friday of the current week, on the team's clock
// (Vienna). Nothing lands on the weekend, and every weekday keeps three stretches free for all four people
// (11:30–12:30, 13:15–14:00, 16:00–17:00), so the team calendar always has an "everyone is free" band to show.

const TZ = "Europe/Vienna";
const MONDAY = weekStart(today(TZ));
/** The weekday the sample data treats as today: Monday 0 to Friday 4. On a weekend it stays on Friday. */
const TODAY = Math.min(weekdayOf(today(TZ)), 4);
/** An instant this week on the team's clock: `weekTime(0, "09:30")` is Monday 09:30 in Vienna. */
const weekTime = (weekday: number, time: string) => atZone(addDays(MONDAY, weekday), parseHHMM(time), TZ).toISOString();
const span = (weekday: number, from: string, to: string) => ({ start: weekTime(weekday, from), end: weekTime(weekday, to) });

const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hourCycle: "h23", ...options });
const part = (f: Intl.DateTimeFormat, iso: string, type: string) => f.formatToParts(new Date(iso)).find((x) => x.type === type)?.value ?? "";
const DAY = fmt({ weekday: "short", day: "numeric", month: "short" });
const CLOCK = fmt({ hour: "2-digit", minute: "2-digit" });
const ZONE = fmt({ hour: "2-digit", timeZoneName: "short" });
const WEEKDAY = fmt({ weekday: "long" });
/** "Thu 17 Dec" */
const dayLabel = (iso: string) => `${part(DAY, iso, "weekday")} ${part(DAY, iso, "day")} ${part(DAY, iso, "month")}`;
const clock = (iso: string) => CLOCK.format(new Date(iso));
/** "Thu 17 Dec 14:00–14:30 CET", the way the backend's manager writes a slot. */
const slotLabel = (slot: { start: string; end: string }) => `${dayLabel(slot.start)} ${clock(slot.start)}–${clock(slot.end)} ${part(ZONE, slot.start, "timeZoneName")}`;
const moment = (iso: string) => `${dayLabel(iso)} ${clock(iso)}`;

// The amber hold: Thursday early in the week, Friday from Thursday on, so it is still ahead on most days.
const HOLD_DAY = TODAY <= 2 ? 3 : 4;
const HOLD = span(HOLD_DAY, "14:00", "14:30");
// The room meeting that is still collecting settles on the next working day, or later today on a Friday.
const GO_LIVE_DAY = Math.min(TODAY + 1, 4);
const GO_LIVE = TODAY < 4 ? span(GO_LIVE_DAY, "11:30", "12:00") : span(4, "16:00", "16:30");
const GO_LIVE_WISH = TODAY < 4 ? "Tomorrow before lunch" : "This afternoon, after four";
const RETRO = span(2, "15:00", "15:45");

/** What `proposeInRoom` in the mock API books when the sample room's countdown ends. */
export const goLiveOutcome = { slot: GO_LIVE, label: slotLabel(GO_LIVE), wish: GO_LIVE_WISH };

// Busy time of the colleagues, as the busy-only route would return it: no titles, on the team's clock.
const BUSY: [from: string, to: string][][] = [
  [["09:00", "10:00"], ["14:00", "15:30"]],
  [["10:30", "11:30"], ["15:00", "16:00"]],
  [["08:30", "09:30"], ["14:30", "15:30"]],
];
const BUSY_OF: Record<string, number> = { "u-tomasz": 0, "u-aiko": 1, "u-jonas": 2 };

/** Busy ranges for GET /api/pa/availability in mock mode: two blocks per person on each weekday of the window. */
export function sampleBusy(userId: string, index: number, start: number, end: number): { start: string; end: string }[] {
  const out: { start: string; end: string }[] = [];
  const last = zoned(end - 1, TZ).day;
  for (let day = zoned(start, TZ).day; day <= last; day = addDays(day, 1)) {
    if (weekdayOf(day) > 4) continue;
    for (const [from, to] of BUSY[BUSY_OF[userId] ?? index % BUSY.length]) {
      const block = { start: atZone(day, parseHHMM(from), TZ).toISOString(), end: atZone(day, parseHHMM(to), TZ).toISOString() };
      if (Date.parse(block.end) > start && Date.parse(block.start) < end) out.push(block);
    }
  }
  return out;
}

const user = (id: string, name: string, expertise: string[], extra: Partial<User> = {}): User => ({
  id,
  name,
  email: `${name.split(" ")[0].toLowerCase()}@studio.test`,
  expertise,
  phone_number: null,
  timezone: "Europe/Vienna",
  work_start: "09:00",
  work_end: "17:00",
  pa_kind: "builtin",
  pa_config: {},
  created_at: at(-10000),
  ...extra,
});

export function makeFixtures() {
  const users: User[] = [
    user("u-mara", "Mara Lindqvist", ["frontend", "react", "accessibility"], { phone_number: "+447700900123" }),
    user("u-tomasz", "Tomasz Wierzbicki", ["python", "backend", "postgres"], { pa_kind: "dots" }),
    user("u-aiko", "Aiko Brandt", ["devops", "docker", "payments"], { timezone: "Europe/London", pa_kind: "grok" }),
    user("u-jonas", "Jonas Feld", ["product", "qa", "client"], { work_start: "08:00" }),
  ];

  const project: Project = {
    id: "p-halden",
    name: "Halden Ferries booking rebuild",
    client: "Halden Ferry Co.",
    description: "Replace the 2014 booking flow with a mobile-first checkout, seat maps and live sailing status.",
    repo_url: "https://git.example/halden/booking",
    created_at: at(-9000),
  };

  let pos = 0;
  const task = (
    id: string,
    title: string,
    status: TaskStatus,
    required_expertise: string[],
    extra: Partial<Task> = {},
  ): Task => ({
    id,
    project_id: project.id,
    title,
    description: "",
    status,
    position: ++pos,
    assignee_id: null,
    offered_to_id: null,
    required_expertise,
    created_at: at(-500 + pos * 10),
    updated_at: at(-400 + pos * 10),
    ...extra,
  });

  const tasks: Task[] = [
    task("t-refunds", "Partial refunds for cancelled sailings", "backlog", ["python", "payments"]),
    task("t-i18n", "Norwegian and German copy for checkout", "backlog", ["frontend"]),
    task("t-loyalty", "Import loyalty card numbers from the old CRM", "backlog", ["python", "postgres"]),
    task("t-seatmap", "Seat map accessibility audit", "todo", ["frontend", "accessibility"], {
      offered_to_id: "u-mara",
      description: "Screen-reader pass over the deck seat picker; WCAG 2.2 AA.",
    }),
    task("t-vehicle", "Vehicle size picker with height limits", "todo", ["frontend", "react"], {
      assignee_id: "u-mara",
    }),
    task("t-status", "Live sailing status from the harbour feed", "todo", ["python", "backend"], {
      assignee_id: "u-tomasz",
    }),
    task("t-checkout", "Mobile checkout with Stripe and 3-D Secure", "in_progress", ["frontend", "payments"], {
      assignee_id: "u-mara",
      description:
        "Two-step checkout: passengers and vehicles, then payment. Stripe Payment Element, 3-D Secure, Apple Pay.",
    }),
    task("t-pricing", "Dynamic pricing API for peak sailings", "in_progress", ["python", "backend"], {
      assignee_id: "u-tomasz",
    }),
    task("t-ci", "Preview deploys for every pull request", "review", ["devops", "docker"], {
      assignee_id: "u-aiko",
    }),
    task("t-emails", "Booking confirmation emails with QR boarding pass", "review", ["backend"], {
      assignee_id: "u-tomasz",
      offered_to_id: null,
    }),
    task("t-auth", "Passwordless sign-in for returning travellers", "done", ["backend"], { assignee_id: "u-aiko" }),
    task("t-design", "Checkout wireframes signed off by the client", "done", ["product", "client"], {
      assignee_id: "u-jonas",
    }),
  ];

  let n = 0;
  const node = (
    id: string,
    parent_id: string | null,
    source: string,
    name: string,
    role: string,
    status: AgentNode["status"],
    goal: string,
    summary: string,
    task_id = "t-checkout",
  ): AgentNode => ({
    id,
    project_id: project.id,
    task_id,
    parent_id,
    owner_user_id: "u-mara",
    source,
    external_id: source === "platform" || source === "docker" ? null : `${source}-${id}`,
    name,
    role,
    goal,
    summary,
    status,
    meta: { run_id: task_id === "t-checkout" ? "r-checkout" : "r-pricing" },
    created_at: at(++n),
    updated_at: at(n + 30),
  });

  const nodes: AgentNode[] = [
    node("n-lead", null, "platform", "Lead", "lead engineer", "running",
      "Ship the two-step mobile checkout behind a feature flag.",
      "Coordinating 4 sub-agents; payment step blocked on a design question."),
    node("n-plan", "n-lead", "docker", "Planner", "planner", "done",
      "Break the checkout into reviewable steps.", "Wrote a 6-step plan and opened the feature branch."),
    node("n-fe", "n-lead", "docker", "Frontend builder", "react", "running",
      "Build the passenger and payment screens.", "Passenger step done; wiring the Payment Element."),
    node("n-stripe", "n-fe", "docker", "Stripe form", "payments", "running",
      "Embed Stripe Payment Element with Apple Pay.", "Handling the requires_action response for 3-D Secure."),
    node("n-3ds", "n-stripe", "external", "3DS test cards", "tester", "pending",
      "Run the 3-D Secure test card matrix.", ""),
    node("n-vqa", "n-fe", "grok", "Visual QA", "reviewer", "waiting",
      "Compare screens against the signed-off wireframes.",
      "Asked Mara: the client's teal fails contrast on the Pay button. Use navy?"),
    node("n-api", "n-lead", "docker", "API builder", "python", "running",
      "Expose /bookings/{id}/payment-intent.", "Endpoint returns a client secret; adding idempotency keys."),
    node("n-mig", "n-api", "docker", "Migrations", "postgres", "done",
      "Add payment_intent_id and paid_at to bookings.", "Migration 0042 applied to the preview database."),
    node("n-contract", "n-api", "dots", "Contract tests", "qa", "failed",
      "Check the API against the mobile client's schema.", "2 of 31 failed: currency is a string, client expects minor units."),
    node("n-sched", "n-lead", "pa", "Scheduling manager", "manager", "done",
      "Book a 30 min checkout review with the client.", "Found Thu 14:00 via Mara's and Jonas's PAs."),
    node("n-pa-mara", "n-sched", "pa", "Mara's PA", "assistant", "done",
      "Offer free slots for Mara.", "Shared 3 free slots."),
    node("n-pa-jonas", "n-sched", "pa", "Jonas's PA", "assistant", "done",
      "Offer free slots for Jonas.", "Shared 2 free slots."),
    // second task, smaller tree
    node("n-p-lead", null, "platform", "Lead", "lead engineer", "running",
      "Peak pricing endpoint with caching.", "Benchmarking the price cache.", "t-pricing"),
    node("n-p-bench", "n-p-lead", "docker", "Load tester", "perf", "running",
      "Hit /prices at 500 rps.", "p95 41 ms after warm-up.", "t-pricing"),
  ];

  const qa = nodes.find((node) => node.id === "n-vqa")!;
  Object.assign(qa.meta, { decision_id: "d-blocked", asked_user_id: "u-mara" });
  nodes.push({
    ...node("n-pricing-first", null, "docker", "Lead", "lead engineer", "failed",
      "Benchmark the peak pricing endpoint.", "The price cache was not available.", "t-pricing"),
    owner_user_id: "u-tomasz", meta: { run_id: "r-pricing-first" }, created_at: at(-42), updated_at: at(-23),
  });

  const runs: Run[] = [
    {
      id: "r-pricing-first",
      project_id: project.id,
      task_id: "t-pricing",
      user_id: "u-tomasz",
      status: "failed",
      error: "Load test failed: the price cache was not available.",
      preview_url: null,
      root_node_id: "n-pricing-first",
      created_at: at(-42),
      finished_at: at(-23),
    },
    {
      id: "r-checkout",
      project_id: project.id,
      task_id: "t-checkout",
      user_id: "u-mara",
      status: "running",
      preview_url: PREVIEW,
      root_node_id: "n-lead",
      created_at: at(0),
    },
    {
      id: "r-pricing",
      project_id: project.id,
      task_id: "t-pricing",
      user_id: "u-tomasz",
      status: "running",
      preview_url: null,
      root_node_id: "n-p-lead",
      created_at: at(5),
    },
  ];

  const logs: Record<string, RunLogEntry[]> = {
    "r-checkout": [
      ["n-lead", "info", "Run started in container halden-checkout-7f2c."],
      ["n-plan", "info", "Plan: passenger step, vehicle step, payment intent API, Payment Element, 3DS, QA."],
      ["n-mig", "tool", "alembic upgrade head  (0042_payment_intent)"],
      ["n-api", "info", "POST /bookings/{id}/payment-intent returns client_secret."],
      ["n-fe", "info", "Passenger step renders on 360 px; 0 axe violations."],
      ["n-contract", "error", "amount: expected integer (minor units), got \"129.00\"."],
      ["n-vqa", "question", "Client teal #2BB3A8 on white is 2.6:1. Ask Mara whether to switch the Pay button to navy."],
      ["n-stripe", "info", "Payment Element mounted; Apple Pay domain verified for preview host."],
    ].map(([node_id, kind, text], i) => ({ seq: i + 1, node_id, kind, text, at: at(i * 3) })),
    "r-pricing-first": [{ seq: 1, node_id: "n-pricing-first", kind: "error", text: "Cache connection failed during warm-up.", at: at(-23) }],
    "r-pricing": [{ seq: 1, node_id: "n-p-lead", kind: "info", text: "Run started.", at: at(5) }],
  };

  const decisions: Decision[] = [
    {
      id: "d-offer",
      user_id: "u-mara",
      kind: "task_offer",
      question: "Take “Seat map accessibility audit”? It needs frontend and accessibility.",
      options: ["accept", "delegate"],
      context: { task_id: "t-seatmap" },
      status: "pending",
      answer: null,
      answered_via: null,
      created_at: at(40),
      answered_at: null,
    },
    {
      id: "d-blocked",
      user_id: "u-mara",
      kind: "agent_blocked",
      question: "Visual QA: the client's teal fails contrast on the Pay button (2.6:1). Switch to navy, or keep teal with a dark label?",
      options: [],
      context: { run_id: "r-checkout", node_id: "n-vqa", task_id: "t-checkout" },
      status: "pending",
      answer: null,
      answered_via: null,
      created_at: at(44),
      answered_at: null,
    },
    {
      id: "d-meet",
      user_id: "u-mara",
      kind: "meeting_confirm",
      question: `Checkout review with Halden: ${WEEKDAY.format(new Date(HOLD.start))} 14:00 to 14:30. Confirm?`,
      options: ["confirm", "decline"],
      context: { meeting_id: "m-review" },
      status: "pending",
      answer: null,
      answered_via: null,
      created_at: at(46),
      answered_at: null,
    },
  ];

  // Meeting logs in the backend's own shape (kinds, labels, typed `data`), so the transcript reads as it does live.
  const MGR = "Temporary manager";
  const ALL = "All PAs";
  const paOf = (id: string) => `${users.find((u) => u.id === id)!.name}'s PA`;
  const nameOf = (id: string) => users.find((u) => u.id === id)!.name;
  const free = (id: string, min: number, slots: { start: string; end: string; preferred?: boolean }[]): Meeting["log"][number] => ({
    from: paOf(id),
    to: MGR,
    kind: "availability",
    text: `${nameOf(id)} is free: ${slots.length} windows.`,
    at: at(min),
    data: { user_id: id, slots: slots.map((x) => ({ preferred: true, ...x })) },
  });
  const yes = (id: string, min: number, by: "pa" | "human" = "pa"): Meeting["log"][number] => ({
    from: paOf(id),
    to: MGR,
    kind: "reply",
    text: by === "pa" ? `Works for ${nameOf(id)}.` : `${nameOf(id)} confirmed personally.`,
    at: at(min),
    data: { user_id: id, accepted: true, decided_by: by },
  });

  const goLiveWindow = { start: weekTime(TODAY, "09:00"), end: weekTime(4, "18:00") };
  const goLiveAsk = `Mara Lindqvist needs "Payments go-live check" (30 min) with Mara Lindqvist, Tomasz Wierzbicki, Aiko Brandt, between ${moment(goLiveWindow.start)} and ${moment(goLiveWindow.end)} (Europe/Vienna). Please send free time only, no event details.`;
  const goLiveAway = "Tomasz Wierzbicki's dot did not answer within 60 s, so the workspace calendar answers for Tomasz Wierzbicki in this request.";
  const goLiveWait = "Everyone's free time is in and a few times work for all of you. If you have a preference, say it here: I will propose in 45 seconds, or sooner once everyone has spoken.";
  const goLiveFree =
    TODAY < 4
      ? [
          free("u-mara", 31, [span(TODAY, "13:15", "14:00"), span(GO_LIVE_DAY, "11:30", "12:30"), { ...span(GO_LIVE_DAY, "17:00", "18:30"), preferred: false }]),
          free("u-tomasz", 32, [span(GO_LIVE_DAY, "10:30", "14:00")]),
          free("u-aiko", 32, [span(GO_LIVE_DAY, "11:30", "13:00"), span(GO_LIVE_DAY, "16:00", "17:00")]),
        ]
      : [
          free("u-mara", 31, [span(4, "13:15", "14:00"), span(4, "16:00", "17:00"), { ...span(4, "17:00", "18:30"), preferred: false }]),
          free("u-tomasz", 32, [span(4, "15:30", "17:00")]),
          free("u-aiko", 32, [span(4, "16:00", "18:00")]),
        ];
  const retroLabel = slotLabel(RETRO);
  const retroSummary = `"Sprint 3 retro" (45 min) is scheduled for ${retroLabel} with all four. Tomasz's dot was not connected, so the workspace calendar answered for him.`;

  const meetings: Meeting[] = [
    {
      id: "m-review",
      title: "Checkout review with Halden",
      status: "confirming",
      slot_start: HOLD.start,
      slot_end: HOLD.end,
      participant_ids: ["u-mara", "u-jonas"],
      project_id: project.id,
      organizer_id: "u-jonas",
      duration_minutes: 30,
      window_start: weekTime(0, "09:00"),
      window_end: weekTime(4, "17:00"),
      created_at: at(20),
      mode: "brokered",
      channel_id: null,
      log: [
        { from: MGR, to: ALL, kind: "request", text: `Jonas Feld needs "Checkout review with Halden" (30 min) with Mara Lindqvist, Jonas Feld, between ${moment(weekTime(0, "09:00"))} and ${moment(weekTime(4, "17:00"))} (Europe/Vienna). Please send free time only, no event details.`, at: at(20) },
        free("u-jonas", 21, [span(HOLD_DAY - 1, "09:00", "10:00"), span(HOLD_DAY, "13:00", "14:30")]),
        free("u-mara", 21, [span(HOLD_DAY - 1, "13:15", "14:00"), span(HOLD_DAY, "14:00", "14:30"), { ...span(HOLD_DAY, "17:00", "18:30"), preferred: false }]),
        { from: MGR, to: ALL, kind: "proposal", text: `Proposal 1: ${slotLabel(HOLD)}. The only time both are free; it is close to the client's deadline, so Mara is asked to confirm it herself.`, at: at(23), data: { slot: HOLD } },
        yes("u-jonas", 24),
      ],
    },
    {
      id: "m-standup",
      title: "Payments go-live check",
      status: "collecting",
      slot_start: null,
      slot_end: null,
      participant_ids: ["u-mara", "u-tomasz", "u-aiko"],
      project_id: project.id,
      organizer_id: "u-mara",
      duration_minutes: 30,
      window_start: goLiveWindow.start,
      window_end: goLiveWindow.end,
      created_at: at(30),
      mode: "channel",
      channel_id: "c-golive",
      // The manager is waiting for remarks: the countdown starts when the sample data loads.
      discussion: { until: new Date(Date.now() + 45_000).toISOString(), seconds: 45, ready_user_ids: ["u-tomasz"] },
      log: [
        { from: MGR, to: ALL, kind: "request", text: goLiveAsk, at: at(30) },
        goLiveFree[0]!,
        { from: paOf("u-tomasz"), to: MGR, kind: "note", text: goLiveAway, at: at(32), data: { user_id: "u-tomasz" } },
        goLiveFree[1]!,
        goLiveFree[2]!,
        { from: MGR, to: ALL, kind: "note", text: goLiveWait, at: at(33) },
      ],
    },
    {
      id: "m-retro",
      title: "Sprint 3 retro",
      status: "scheduled",
      slot_start: RETRO.start,
      slot_end: RETRO.end,
      participant_ids: ["u-mara", "u-tomasz", "u-aiko", "u-jonas"],
      project_id: project.id,
      organizer_id: "u-mara",
      duration_minutes: 45,
      window_start: weekTime(0, "09:00"),
      window_end: weekTime(2, "18:00"),
      created_at: at(-300),
      mode: "brokered",
      channel_id: null,
      summary: retroSummary,
      log: [
        { from: MGR, to: ALL, kind: "request", text: `Mara Lindqvist needs "Sprint 3 retro" (45 min) with Mara Lindqvist, Tomasz Wierzbicki, Aiko Brandt, Jonas Feld, between ${moment(weekTime(0, "09:00"))} and ${moment(weekTime(2, "18:00"))} (Europe/Vienna). Please send free time only, no event details.`, at: at(-300) },
        free("u-aiko", -299, [span(2, "15:00", "17:00")]),
        { from: paOf("u-tomasz"), to: MGR, kind: "note", text: "Tomasz Wierzbicki has no dot connected yet, so the workspace calendar answers for Tomasz Wierzbicki.", at: at(-299), data: { user_id: "u-tomasz" } },
        free("u-tomasz", -298, [span(2, "14:00", "16:00")]),
        free("u-mara", -298, [span(1, "13:15", "15:00"), span(2, "15:00", "17:00")]),
        free("u-jonas", -297, [span(2, "13:00", "16:00")]),
        { from: MGR, to: ALL, kind: "proposal", text: `Proposal 1: ${retroLabel}. The one stretch all four have free.`, at: at(-295), data: { slot: RETRO } },
        yes("u-aiko", -294),
        yes("u-tomasz", -294),
        yes("u-jonas", -294),
        yes("u-mara", -293),
        { from: MGR, to: ALL, kind: "confirm", text: `Confirmed: "Sprint 3 retro" on ${retroLabel}. It is in every calendar.`, at: at(-292), data: { slot: RETRO } },
        { from: MGR, to: "Project manager", kind: "summary", text: retroSummary, at: at(-291) },
      ],
    },
  ];

  const walkthrough = [span(GO_LIVE_DAY, "11:30", "12:00"), span(GO_LIVE_DAY, "13:15", "13:45")];
  const channels: Channel[] = [
    {
      id: "c-golive",
      title: "Scheduling: Payments go-live check",
      topic: "Find a time for \"Payments go-live check\".",
      status: "open",
      participant_ids: ["u-mara", "u-tomasz", "u-aiko"],
      project_id: project.id,
      meeting_id: "m-standup",
      created_at: at(30),
      messages: [
        { id: "cm1", from_kind: "manager", from_user_id: null, text: goLiveAsk, at: at(30) },
        { id: "cm2", from_kind: "pa", from_user_id: "u-mara", text: `${goLiveFree[0]!.text} Mara Lindqvist works 09:00–17:00 Europe/Vienna.`, at: at(31) },
        { id: "cm3", from_kind: "pa", from_user_id: "u-tomasz", text: goLiveAway, at: at(32) },
        { id: "cm4", from_kind: "pa", from_user_id: "u-tomasz", text: `${goLiveFree[1]!.text} Tomasz Wierzbicki works 09:00–17:00 Europe/Vienna.`, at: at(32) },
        { id: "cm5", from_kind: "pa", from_user_id: "u-aiko", text: `${goLiveFree[2]!.text} Aiko Brandt works 09:00–17:00 Europe/London.`, at: at(32) },
        { id: "cm6", from_kind: "manager", from_user_id: null, text: goLiveWait, at: at(33) },
        { id: "cm7", from_kind: "human", from_user_id: "u-tomasz", text: `${GO_LIVE_WISH} would suit me best, before the deploy.`, at: at(35) },
      ],
    },
    {
      id: "c-pricing",
      title: "Peak pricing rollout",
      topic: "Agree which week the peak pricing endpoint goes live.",
      status: "open",
      participant_ids: ["u-mara", "u-tomasz", "u-jonas"],
      project_id: project.id,
      meeting_id: null,
      created_at: at(-120),
      messages: [
        { id: "cp1", from_kind: "manager", from_user_id: null, text: "Goal: Agree which week the peak pricing endpoint goes live. In this room: Mara Lindqvist, Tomasz Wierzbicki, Jonas Feld and their PAs. PAs speak for their owners and share free time and preferences only, never what is in a calendar. I will call the decision and close the channel once it is settled.", at: at(-120) },
        { id: "cp2", from_kind: "human", from_user_id: "u-jonas", text: "The client would like it before their January campaign. Can we walk through it this week?", at: at(-118) },
        { id: "cp3", from_kind: "manager", from_user_id: null, text: `Checking ${dayLabel(walkthrough[0]!.start)} for a 30-minute walkthrough. PAs, please post free time.`, at: at(-118) },
        { id: "cp4", from_kind: "pa", from_user_id: "u-mara", text: `Mara Lindqvist is free: ${slotLabel(span(GO_LIVE_DAY, "11:30", "12:30"))}; ${slotLabel(span(GO_LIVE_DAY, "13:15", "14:00"))}.`, at: at(-117) },
        { id: "cp5", from_kind: "pa", from_user_id: "u-tomasz", text: `Tomasz Wierzbicki is free: ${slotLabel(span(GO_LIVE_DAY, "10:30", "14:00"))}.`, at: at(-117) },
        { id: "cp6", from_kind: "pa", from_user_id: "u-jonas", text: `Jonas Feld is free: ${slotLabel(span(GO_LIVE_DAY, "09:30", "14:30"))}.`, at: at(-117) },
        { id: "cp7", from_kind: "manager", from_user_id: null, text: `Everyone is free for 30 min at: ${walkthrough.map(slotLabel).join("; ")}.`, at: at(-116) },
      ],
    },
  ];

  const memory: MemoryEntry[] = [
    { id: "mem1", kind: "preference", text: "Halden's product owner only takes calls Tuesday to Thursday afternoons.", created_at: at(-2000) },
    { id: "mem2", kind: "decision", text: "Prices are stored in minor units (øre/cents) everywhere; the mobile app depends on it.", created_at: at(-800) },
    { id: "mem3", kind: "team", text: "Aiko works London hours; schedule infra reviews after 10:00 Vienna.", created_at: at(-400) },
    { id: "mem4", kind: "client", text: "Brand teal #2BB3A8 is fixed for logos but may be darkened for buttons (agreed 12 Dec).", created_at: at(-60) },
  ];

  const phone: PhoneStatus = {
    number: "+44 7700 900461",
    agent_id: "ap_halden_demo",
    spent_today_usd: 1.84,
    daily_cap_usd: 4,
    enabled: true,
  };

  return { users, projects: [project], tasks, nodes, runs, logs, decisions, meetings, channels, memory, phone, calendar: makeCalendar("u-mara") };
}

// ---- calendar: Mara's own events, Monday to Friday of last week, this week and the two after ------------

const CALENDAR_EXTRAS: [title: string, from: string, minutes: number, attendees?: string[]][][] = [
  [["Halden weekly", "10:00", 60, ["Halden Ferry Co."]], ["Focus: checkout flow", "14:00", 90]],
  [["1:1 with Jonas", "11:00", 30, ["Jonas Feld"]], ["Accessibility clinic", "15:00", 45]],
  [["Dentist", "08:00", 60], ["Design review: seat map", "10:00", 60, ["Jonas Feld", "Aiko Brandt"]]],
  [["Sprint planning", "09:45", 75], ["Payments sync", "14:30", 30, ["Aiko Brandt"]]],
  [["Focus: vehicle picker", "10:00", 90], ["Demo prep", "14:30", 60]],
];

function makeCalendar(userId: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const add = (weekday: number, title: string, from: string, minutes: number, attendees: string[] = []) => {
    const start = Date.parse(weekTime(weekday, from));
    out.push({
      id: `ev-${out.length + 1}`,
      user_id: userId,
      title,
      start: new Date(start).toISOString(),
      end: new Date(start + minutes * 60_000).toISOString(),
      attendees,
      notes: title.startsWith("Focus") ? "Phone off. Only the checkout branch." : "",
      source: "seed",
      meeting_id: null,
    });
  };
  for (let week = -1; week <= 2; week++) {
    for (let weekday = 0; weekday < 5; weekday++) {
      const day = week * 7 + weekday;
      add(day, "Team standup", "09:30", 15);
      add(day, "Lunch", "12:30", 45);
      for (const [title, from, minutes, attendees] of CALENDAR_EXTRAS[weekday]) add(day, title, from, minutes, attendees);
    }
  }
  return out;
}

const PREVIEW =
  "data:text/html;charset=utf-8," +
  encodeURIComponent(`<!doctype html><html><body style="margin:0;font:15px system-ui;background:#f6f8fa;color:#123">
<div style="background:#0b3a5b;color:#fff;padding:14px 16px;font-weight:700">Halden Ferries</div>
<div style="padding:16px"><div style="font-size:13px;color:#567">Step 2 of 2</div><h2 style="margin:4px 0 12px">Payment</h2>
<div style="background:#fff;border:1px solid #cdd6df;border-radius:8px;padding:12px;margin-bottom:10px">Oslo to Kiel, 22 Dec, 2 adults, 1 car<br><b>NOK 3,480</b></div>
<div style="background:#fff;border:1px solid #cdd6df;border-radius:8px;padding:12px;height:90px;color:#789">Card number</div>
<button style="margin-top:14px;width:100%;padding:12px;border:0;border-radius:8px;background:#0b3a5b;color:#fff;font-weight:700">Pay NOK 3,480</button></div></body></html>`);
