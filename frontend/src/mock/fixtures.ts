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

const T0 = Date.parse("2026-12-18T08:00:00Z");
export const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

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
    user("u-jonas", "Jonas Feld", ["product", "qa", "client"], { work_start: "08:00", work_end: "16:00" }),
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
    meta: {},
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

  const runs: Run[] = [
    {
      id: "r-checkout",
      task_id: "t-checkout",
      user_id: "u-mara",
      status: "running",
      preview_url: PREVIEW,
      root_node_id: "n-lead",
      created_at: at(0),
    },
    {
      id: "r-pricing",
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
      question: "Checkout review with Halden: Thursday 14:00 to 14:30. Confirm?",
      options: ["confirm", "decline"],
      context: { meeting_id: "m-review" },
      status: "pending",
      answer: null,
      answered_via: null,
      created_at: at(46),
      answered_at: null,
    },
  ];

  const meetings: Meeting[] = [
    {
      id: "m-review",
      title: "Checkout review with Halden",
      status: "confirming",
      slot_start: "2026-12-24T13:00:00Z",
      slot_end: "2026-12-24T13:30:00Z",
      participant_ids: ["u-mara", "u-jonas"],
      project_id: project.id,
      mode: "brokered",
      channel_id: null,
      log: [
        { from: "manager", to: "pa:u-mara", text: "Need 30 min between Mon 22 and Thu 24 Dec, 09:00 to 17:00. Which slots are free?", at: at(20) },
        { from: "manager", to: "pa:u-jonas", text: "Need 30 min between Mon 22 and Thu 24 Dec, 09:00 to 17:00. Which slots are free?", at: at(20) },
        { from: "pa:u-mara", to: "manager", text: "Free: Tue 22 10:00 to 11:00, Thu 24 13:00 to 15:00, Thu 24 16:00 to 16:30.", at: at(21) },
        { from: "pa:u-jonas", to: "manager", text: "Free: Wed 23 09:00 to 10:00, Thu 24 13:00 to 14:00.", at: at(22) },
        { from: "manager", to: "pa:u-mara", text: "Proposing Thu 24 13:00 to 13:30. Please hold it.", at: at(23) },
        { from: "manager", to: "pa:u-jonas", text: "Proposing Thu 24 13:00 to 13:30. Please hold it.", at: at(23) },
        { from: "pa:u-jonas", to: "manager", text: "Held. Jonas confirmed.", at: at(24) },
        { from: "pa:u-mara", to: "manager", text: "Held. Waiting for Mara to confirm.", at: at(25) },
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
      mode: "channel",
      channel_id: "c-golive",
      duration_minutes: 20,
      window_start: "2026-12-18T08:00:00Z",
      window_end: "2026-12-21T16:00:00Z",
      log: [],
    },
    {
      id: "m-retro",
      title: "Sprint 3 retro",
      status: "scheduled",
      slot_start: "2026-12-19T14:00:00Z",
      slot_end: "2026-12-19T14:45:00Z",
      participant_ids: ["u-mara", "u-tomasz", "u-aiko", "u-jonas"],
      project_id: project.id,
      mode: "brokered",
      channel_id: null,
      log: [
        { from: "manager", to: "pa:u-aiko", text: "45 min on Fri 19 Dec, afternoon?", at: at(-300) },
        { from: "pa:u-aiko", to: "manager", text: "Free: Fri 19 14:00 to 16:00.", at: at(-299) },
        { from: "manager", to: "pa:u-tomasz", text: "45 min on Fri 19 Dec, afternoon?", at: at(-300) },
        { from: "pa:u-tomasz", to: "manager", text: "Free: Fri 19 13:00 to 15:00.", at: at(-298) },
        { from: "manager", to: "pa:u-mara", text: "45 min on Fri 19 Dec, afternoon?", at: at(-300) },
        { from: "pa:u-mara", to: "manager", text: "Free: Fri 19 14:00 to 17:00.", at: at(-298) },
        { from: "manager", to: "pa:u-jonas", text: "45 min on Fri 19 Dec, afternoon?", at: at(-300) },
        { from: "pa:u-jonas", to: "manager", text: "Free: Fri 19 12:00 to 15:00.", at: at(-297) },
        { from: "manager", to: "all", text: "Booked Fri 19 14:00 to 14:45 for everyone.", at: at(-290) },
      ],
    },
  ];

  const channels: Channel[] = [
    {
      id: "c-golive",
      title: "Payments go-live check",
      topic: "Find 20 minutes this week to sign off Stripe live keys before Monday.",
      status: "open",
      participant_ids: ["u-mara", "u-tomasz", "u-aiko"],
      project_id: project.id,
      messages: [
        { id: "cm1", from_kind: "manager", from_user_id: null, text: "We need 20 minutes before Monday with Mara, Tomasz and Aiko. PAs, what can you offer?", at: at(30) },
        { id: "cm2", from_kind: "pa", from_user_id: "u-mara", text: "Mara is free Fri 10:00 to 12:00 and Mon 08:30 to 09:00.", at: at(31) },
        { id: "cm3", from_kind: "pa", from_user_id: "u-aiko", text: "Aiko is free Fri 09:00 to 11:00 (London time, so 10:00 to 12:00 Vienna).", at: at(31) },
        { id: "cm4", from_kind: "pa", from_user_id: "u-tomasz", text: "Tomasz has nothing free on Friday. Monday 08:00 to 10:00 works.", at: at(32) },
        { id: "cm5", from_kind: "manager", from_user_id: null, text: "Overlap: Mon 08:30 to 09:00 Vienna. Aiko, that is 07:30 in London, outside working hours. Can Aiko make an exception?", at: at(33) },
        { id: "cm6", from_kind: "human", from_user_id: "u-tomasz", text: "I can move my Friday dentist slot if that helps, 11:00 to 11:20 would work.", at: at(35) },
        { id: "cm7", from_kind: "pa", from_user_id: "u-aiko", text: "Fri 11:00 to 11:20 Vienna is inside Aiko's free window.", at: at(36) },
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

// ---- calendar: Mara's own events, five weeks of weekdays around T0 (Vienna winter time, UTC+1) ----------

const CALENDAR_EXTRAS: [title: string, hour: number, minutes: number, attendees?: string[]][][] = [
  [["Halden weekly", 10, 60, ["Halden Ferry Co."]], ["Focus: checkout flow", 14, 120]],
  [["1:1 with Jonas", 11, 30, ["Jonas Feld"]], ["Accessibility clinic", 15, 45]],
  [["Design review: seat map", 10, 60, ["Jonas Feld", "Aiko Brandt"]], ["Dentist", 16, 60]],
  [["Sprint planning", 9.75, 75], ["Payments sync", 14.5, 30, ["Aiko Brandt"]]],
  [["Focus: vehicle picker", 10, 90], ["Demo prep", 15, 60]],
];

function makeCalendar(userId: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const add = (day: number, title: string, hour: number, minutes: number, attendees: string[] = []) => {
    const start = day + (hour - 1) * 3_600_000; // Vienna is UTC+1 in winter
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
  const first = Date.parse("2026-12-07T00:00:00Z"); // a Monday
  for (let i = 0; i < 35; i++) {
    const weekday = i % 7;
    if (weekday > 4) continue;
    const day = first + i * 86_400_000;
    add(day, "Team standup", 9.5, 15);
    add(day, "Lunch", 12.5, 45);
    for (const [title, hour, minutes, attendees] of CALENDAR_EXTRAS[(weekday + Math.floor(i / 7)) % 5]) add(day, title, hour, minutes, attendees);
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
