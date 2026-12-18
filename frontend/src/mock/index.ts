/*
 * DEV-ONLY fixture mode. Open any page with ?mock=1 (sticks for the tab; ?mock=0 turns it off).
 * It answers every API call from an in-memory copy of ./fixtures and emits live events locally, so the board,
 * tree and inbox can be developed without the board / execution / pa / phone backends.
 * Windows of the same browser stay in sync through a BroadcastChannel, which is enough to try the
 * "second window moves in real time" behaviour.
 *
 * To remove: delete src/mock/ and the two imports of "../mock" (api/client.ts, live/useLive.tsx).
 */
import { ApiError, getToken } from "../api/client";
import type { AgentNode, CalendarEvent, Channel, ChannelMessage, Decision, LiveEvent, Meeting, Run, Task } from "../api/types";
import { makeFixtures } from "./fixtures";

const FLAG = "workbench.mock";

export function mockEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const p = new URLSearchParams(window.location.search).get("mock");
  if (p === "1") sessionStorage.setItem(FLAG, "1");
  if (p === "0") sessionStorage.removeItem(FLAG);
  return sessionStorage.getItem(FLAG) === "1";
}

type DB = ReturnType<typeof makeFixtures>;
let db: DB | null = null;
const getDb = () => (db ??= makeFixtures());

// ---- event bus ----------------------------------------------------------

type Handler = (e: LiveEvent) => void;
const handlers = new Set<Handler>();
const bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("workbench-mock") : null;

function emit(type: LiveEvent["type"], data: unknown, broadcast = true) {
  const event = { type, topic: "mock", data: structuredClone(data) } as LiveEvent;
  queueMicrotask(() => handlers.forEach((h) => h(event)));
  if (broadcast) bc?.postMessage(event);
}

bc?.addEventListener("message", (m: MessageEvent<LiveEvent>) => {
  applyRemote(m.data);
  handlers.forEach((h) => h(m.data));
});

function upsert<T extends { id: string }>(list: T[], item: T) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else list.push(item);
}

function applyRemote(e: LiveEvent) {
  const d = getDb();
  switch (e.type) {
    case "task.created":
    case "task.updated":
      return upsert(d.tasks, e.data);
    case "task.deleted":
      d.tasks = d.tasks.filter((t) => t.id !== e.data.id);
      return;
    case "decision.requested":
    case "decision.answered":
      return upsert(d.decisions, e.data);
    case "agent_node.upserted":
      return upsert(d.nodes, e.data);
    case "run.updated":
      return upsert(d.runs, e.data);
    case "meeting.updated":
      return upsert(d.meetings, e.data);
    case "channel.message": {
      const c = d.channels.find((x) => x.id === e.data.channel_id);
      if (c && !(c.messages ??= []).some((m) => m.id === e.data.id)) c.messages.push(e.data);
      return;
    }
  }
}

export function mockSubscribe(h: Handler): () => void {
  handlers.add(h);
  startSimulator();
  return () => handlers.delete(h);
}

// ---- simulator: keeps the running tree and log moving ------------------

let simStarted = false;
const LINES: Record<string, string[]> = {
  "n-stripe": [
    "Confirming PaymentIntent with return_url for 3-D Secure.",
    "Apple Pay sheet shows NOK 3,480; line items match the booking.",
    "Handling card_declined with an inline message under the card field.",
  ],
  "n-api": [
    "Idempotency-Key header honoured; replayed request returns the same intent.",
    "Amounts now sent in minor units (348000).",
    "Webhook payment_intent.succeeded marks the booking paid.",
  ],
  "n-fe": ["Payment step wired to the API.", "Loading state on Pay button while confirming.", "Back button keeps the passenger data."],
  "n-p-bench": ["p95 39 ms at 500 rps.", "Cache hit ratio 94%.", "p95 44 ms with cold cache."],
};

function startSimulator() {
  if (simStarted) return;
  simStarted = true;
  let tick = 0;
  setInterval(() => {
    const d = getDb();
    const ids = Object.keys(LINES);
    const nodeId = ids[tick % ids.length];
    const node = d.nodes.find((n) => n.id === nodeId);
    tick++;
    if (!node || node.status !== "running") return;
    const run = d.runs.find((r) => r.task_id === node.task_id);
    if (!run || run.status !== "running") return;
    const text = LINES[nodeId][Math.floor(tick / ids.length) % LINES[nodeId].length];
    const updated: AgentNode = { ...node, summary: text, updated_at: new Date().toISOString() };
    upsert(d.nodes, updated);
    emit("agent_node.upserted", updated, false);
    const log = (d.logs[run.id] ??= []);
    const entry = { seq: log.length + 1, node_id: nodeId, kind: "info", text, at: new Date().toISOString(), run_id: run.id };
    log.push(entry);
    emit("run.log", entry, false);
  }, 3500);
}

// ---- request router -----------------------------------------------------

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
let counter = 0;
const nid = (p: string) => `${p}-${Date.now().toString(36)}${(counter++).toString(36)}`;

function notFound(path: string): never {
  throw new ApiError(404, "Not Found", path);
}

export async function mockRequest<T>(method: string, fullPath: string, body?: unknown): Promise<T> {
  await delay(120);
  const d = getDb();
  const [path, qs] = fullPath.split("?");
  const params = new URLSearchParams(qs);
  const b = (body ?? {}) as Record<string, unknown>;
  // Mock sessions: the token is "mock:<user id>"; anything else (no token, a real one) is Mara.
  const token = getToken();
  const me = token?.startsWith("mock:") && d.users.some((u) => u.id === token.slice(5)) ? token.slice(5) : "u-mara";
  const m = (re: RegExp) => path.match(re);
  let r: RegExpMatchArray | null;
  const out = (v: unknown) => structuredClone(v) as T;

  // auth: every sign-in works, so the sign-in pages can be developed without a backend
  if (path === "/api/auth/config")
    return out({ dev_mode: true, demo_users: d.users.map(({ id, name, expertise }) => ({ id, name, expertise })), min_password: 8 });
  if (path === "/api/auth/me") return out(d.users.find((u) => u.id === me));
  if (path === "/api/auth/dev-login") {
    const u = d.users.find((x) => x.id === b.user_id) ?? notFound(path);
    return out({ token: `mock:${u.id}`, user: u });
  }
  if (path === "/api/auth/login") {
    const u = d.users.find((x) => x.name.toLowerCase().startsWith(String(b.username).toLowerCase())) ?? d.users[0];
    return out({ token: `mock:${u.id}`, user: u });
  }
  if (path === "/api/auth/signup") {
    const u = { ...d.users[0], id: nid("u"), name: String(b.name), username: String(b.username), email: `${b.username}@users.local`, expertise: [], created_at: now() };
    d.users.push(u);
    return out({ token: `mock:${u.id}`, user: u });
  }
  if (path === "/api/auth/password") return out({ token: `mock:${me}` });
  if (path === "/api/auth/logout") return out({ ok: true });

  // core
  if (path === "/api/users" && method === "GET") return out(d.users);
  if (path === "/api/users" && method === "POST") {
    const u = { ...d.users[0], ...b, id: nid("u"), created_at: now() } as (typeof d.users)[number];
    d.users.push(u);
    return out(u);
  }
  if ((r = m(/^\/api\/users\/([^/]+)$/)) && method === "PATCH") {
    const u = d.users.find((x) => x.id === r![1]) ?? notFound(path);
    Object.assign(u, b);
    emit("user.updated", u);
    return out(u);
  }
  if (path === "/api/dev/seed" || path === "/api/pa/seed") return out({ ok: true });
  if (path === "/api/decisions") {
    return out(
      d.decisions.filter(
        (x) =>
          (!params.get("user_id") || x.user_id === params.get("user_id")) &&
          (!params.get("status") || x.status === params.get("status")),
      ),
    );
  }
  if ((r = m(/^\/api\/decisions\/([^/]+)\/answer$/))) {
    const dec = d.decisions.find((x) => x.id === r![1]);
    if (!dec || dec.status !== "pending") throw new ApiError(409, "Decision not found or already answered", path);
    Object.assign(dec, { status: "answered", answer: String(b.answer), answered_via: "app", answered_at: now() });
    emit("decision.answered", dec);
    onAnswer(dec);
    return out(dec);
  }

  // board
  if (path === "/api/projects") return out(d.projects);
  if ((r = m(/^\/api\/projects\/([^/]+)$/))) return out(d.projects.find((p) => p.id === r![1]) ?? notFound(path));
  if ((r = m(/^\/api\/projects\/([^/]+)\/tasks$/))) {
    if (method === "GET") return out(d.tasks.filter((t) => t.project_id === r![1]));
    const col = d.tasks.filter((t) => t.status === (b.status ?? "backlog"));
    const t: Task = {
      id: nid("t"),
      project_id: r[1],
      title: String(b.title),
      description: String(b.description ?? ""),
      status: (b.status as Task["status"]) ?? "backlog",
      position: Math.max(0, ...col.map((x) => x.position)) + 1,
      assignee_id: null,
      offered_to_id: null,
      required_expertise: (b.required_expertise as string[]) ?? [],
      created_at: now(),
      updated_at: now(),
    };
    d.tasks.push(t);
    emit("task.created", t);
    return out(t);
  }
  if ((r = m(/^\/api\/projects\/([^/]+)\/plan$/))) {
    await delay(900);
    const brief = String(b.brief ?? "");
    const titles = brief
      .split(/[.\n]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 6)
      .slice(0, 4);
    const made = (titles.length ? titles : ["Clarify scope with the client"]).map((title, i) => {
      const t: Task = {
        id: nid("t"),
        project_id: r![1],
        title: title.charAt(0).toUpperCase() + title.slice(1),
        description: `From brief: ${brief.slice(0, 120)}`,
        status: "backlog",
        position: 100 + i,
        assignee_id: null,
        offered_to_id: null,
        required_expertise: [["frontend"], ["backend"], ["python"], ["qa"]][i % 4],
        created_at: now(),
        updated_at: now(),
      };
      d.tasks.push(t);
      emit("task.created", t);
      return t;
    });
    return out(made);
  }
  if ((r = m(/^\/api\/projects\/([^/]+)\/memory$/))) return out(d.memory);
  // My own calendar (owner only on the real backend): a plain working day, today, plus tomorrow morning.
  if ((r = m(/^\/api\/pa\/calendar\/([^/]+)$/)) && method === "GET") {
    const day = (offset: number, h: number, min: number) => {
      const t = new Date();
      t.setDate(t.getDate() + offset);
      t.setHours(h, min, 0, 0);
      return t.toISOString();
    };
    const ev = (id: string, title: string, offset: number, h: number, min: number, len: number) => {
      const start = day(offset, h, min);
      return { id, user_id: r![1], title, start, end: new Date(Date.parse(start) + len * 60_000).toISOString(), attendees: [], notes: "", source: "seed", meeting_id: null };
    };
    return out([
      ev("ev1", "Team standup", 0, 9, 30, 15),
      ev("ev2", "Halden weekly", 0, 11, 0, 45),
      ev("ev3", "Lunch", 0, 12, 30, 45),
      ev("ev4", "Accessibility review", 0, 15, 0, 60),
      ev("ev5", "Focus: checkout polish", 0, 16, 30, 90),
      ev("ev6", "Team standup", 1, 9, 30, 15),
    ]);
  }
  if ((r = m(/^\/api\/tasks\/([^/]+)$/))) {
    const t = d.tasks.find((x) => x.id === r![1]) ?? notFound(path);
    if (method === "DELETE") {
      d.tasks = d.tasks.filter((x) => x.id !== t.id);
      emit("task.deleted", t);
      return out({ ok: true });
    }
    if (method === "GET") return out(t);
    Object.assign(t, b, { updated_at: now() });
    emit("task.updated", t);
    return out(t);
  }
  if ((r = m(/^\/api\/users\/([^/]+)\/tasks$/)))
    return out(d.tasks.filter((t) => t.assignee_id === r![1] || t.offered_to_id === r![1]));
  if ((r = m(/^\/api\/tasks\/([^/]+)\/offer$/))) {
    const t = d.tasks.find((x) => x.id === r![1]) ?? notFound(path);
    const target =
      (b.user_id as string | undefined) ??
      d.users
        .map((u) => ({ u, score: u.expertise.filter((e) => t.required_expertise.includes(e)).length }))
        .sort((a, z) => z.score - a.score)[0].u.id;
    return out(offerTask(t, target));
  }

  // execution
  if ((r = m(/^\/api\/tasks\/([^/]+)\/deploy$/))) return out(deploy(r[1], me));
  if (path === "/api/runs") {
    const uid = params.get("user_id");
    const active = params.get("active") === "true";
    return out(
      d.runs.filter(
        (x) => (!uid || x.user_id === uid) && (!active || !["done", "failed", "stopped"].includes(x.status)),
      ),
    );
  }
  if ((r = m(/^\/api\/runs\/([^/]+)$/))) return out(d.runs.find((x) => x.id === r![1]) ?? notFound(path));
  if ((r = m(/^\/api\/tasks\/([^/]+)\/run$/))) {
    const runs = d.runs.filter((x) => x.task_id === r![1]);
    return out(runs[runs.length - 1] ?? notFound(path));
  }
  if ((r = m(/^\/api\/runs\/([^/]+)\/(pause|resume|stop)$/))) {
    const run = d.runs.find((x) => x.id === r![1]) ?? notFound(path);
    run.status = r[2] === "pause" ? "paused" : r[2] === "resume" ? "running" : "stopped";
    emit("run.updated", run);
    return out(run);
  }
  if ((r = m(/^\/api\/runs\/([^/]+)\/message$/))) {
    const run = d.runs.find((x) => x.id === r![1]) ?? notFound(path);
    const log = (d.logs[run.id] ??= []);
    const entry = { seq: log.length + 1, node_id: run.root_node_id, kind: "user", text: String(b.text), at: now(), run_id: run.id };
    log.push(entry);
    emit("run.log", entry);
    return out({ ok: true });
  }
  if ((r = m(/^\/api\/runs\/([^/]+)\/log$/))) {
    const after = Number(params.get("after") ?? 0);
    return out((d.logs[r[1]] ?? []).filter((e) => e.seq > after));
  }
  if ((r = m(/^\/api\/tasks\/([^/]+)\/tree$/))) return out({ nodes: d.nodes.filter((n) => n.task_id === r![1]) });
  if ((r = m(/^\/api\/tasks\/([^/]+)\/share$/))) return out({ token: `mock-${r[1]}` });
  if ((r = m(/^\/api\/shared\/mock-([^/]+)$/))) {
    const t = d.tasks.find((x) => x.id === r![1]) ?? notFound(path);
    const run = d.runs.find((x) => x.task_id === t.id) ?? null;
    return out({ task: t, run, nodes: d.nodes.filter((n) => n.task_id === t.id), people: d.users.map(({ id, name }) => ({ id, name })) });
  }
  if ((r = m(/^\/api\/shared\/mock-([^/]+)\/log$/))) {
    const run = d.runs.find((x) => x.task_id === r![1]);
    return out(run ? (d.logs[run.id] ?? []) : []);
  }

  // pa
  if (path === "/api/pa/availability") {
    // Two fixed busy blocks per person per day of the window: enough to draw the team calendar.
    const start = new Date(params.get("start") ?? now());
    const end = new Date(params.get("end") ?? now());
    const busy: Record<string, { start: string; end: string }[]> = {};
    (params.get("user_ids") ?? "").split(",").filter(Boolean).forEach((uid, i) => {
      busy[uid] = [];
      for (let day = new Date(start); day < end; day = new Date(day.getTime() + 86400_000)) {
        for (const [h, len] of [[9 + (i % 3), 1], [13 + ((i * 2) % 3), 1.5]]) {
          const s = new Date(day.getTime() + 12 * 3600_000); // noon of the asked day, whatever zone the window was cut in
          s.setUTCHours(h, 0, 0, 0);
          busy[uid].push({ start: s.toISOString(), end: new Date(s.getTime() + len * 3600_000).toISOString() });
        }
      }
    });
    return out({ start: start.toISOString(), end: end.toISOString(), busy });
  }
  if ((r = m(/^\/api\/pa\/calendar\/([^/]+)$/))) {
    // Owner only, like the real route.
    if (r[1] !== me) throw new ApiError(403, "A calendar is visible to its owner only", path);
    const [from, to] = [Date.parse(params.get("start") ?? "") || 0, Date.parse(params.get("end") ?? "") || Infinity];
    return out(d.calendar.filter((e) => e.user_id === me && Date.parse(e.end) > from && Date.parse(e.start) < to));
  }
  if ((r = m(/^\/api\/pa\/calendar\/([^/]+)\/events$/)) && method === "POST") {
    if (r[1] !== me) throw new ApiError(403, "A calendar is visible to its owner only", path);
    const e: CalendarEvent = {
      id: nid("ev"),
      user_id: me,
      title: String(b.title),
      start: new Date(String(b.start)).toISOString(),
      end: new Date(String(b.end)).toISOString(),
      attendees: (b.attendees as string[]) ?? [],
      notes: String(b.notes ?? ""),
      source: "user",
      meeting_id: null,
    };
    d.calendar.push(e);
    return out(e);
  }
  if (path === "/api/pa/meetings" && method === "GET") return out(d.meetings);
  if (path === "/api/pa/meetings" && method === "POST") return out(requestMeeting(b));
  if ((r = m(/^\/api\/pa\/meetings\/([^/]+)$/))) return out(d.meetings.find((x) => x.id === r![1]) ?? notFound(path));
  if (path === "/api/pa/chat") {
    await delay(700);
    const msg = String(b.message ?? "").toLowerCase();
    if (msg.includes("meet") || msg.includes("call"))
      return out({ reply: "I can set that up. Use the meeting form and I'll offer your free slots to the manager; nothing else from your calendar leaves me.", meeting_ids: [], tools_used: [] });
    return out({ reply: "Today you're free 13:00 to 15:00 and after 16:30. Your next commitment is the checkout review hold on Thursday.", meeting_ids: [], tools_used: [] });
  }
  if (path === "/api/pa/channels" && method === "GET") {
    const uid = params.get("user_id");
    return out(d.channels.filter((c) => !uid || c.participant_ids.includes(uid)));
  }
  if (path === "/api/pa/channels" && method === "POST") {
    const c: Channel = {
      id: nid("c"),
      title: String(b.title),
      topic: String(b.topic ?? ""),
      status: "open",
      participant_ids: (b.participant_ids as string[]) ?? [],
      project_id: (b.project_id as string) ?? null,
      messages: [],
    };
    d.channels.unshift(c);
    emit("channel.updated", c);
    managerSays(c, "Opening the room. Each PA: please share free slots that fit the topic.");
    return out(c);
  }
  if ((r = m(/^\/api\/pa\/channels\/([^/]+)$/))) return out(d.channels.find((x) => x.id === r![1]) ?? notFound(path));
  if ((r = m(/^\/api\/pa\/channels\/([^/]+)\/messages$/))) {
    const c = d.channels.find((x) => x.id === r![1]) ?? notFound(path);
    const msg: ChannelMessage = { id: nid("cm"), from_kind: "human", from_user_id: me, text: String(b.text), at: now(), channel_id: c.id };
    (c.messages ??= []).push(msg);
    emit("channel.message", msg);
    setTimeout(() => managerSays(c, "Noted. Re-checking the overlap with that in mind."), 1400);
    return out(msg);
  }

  // phone
  if (path === "/api/phone/status") return out(d.phone);
  if (path === "/api/phone/test") return out({ ok: true });

  // connect: the outside-assistant token and paste-in text (settings)
  if (path === "/api/connect/instructions") {
    const kind = params.get("kind") ?? d.users.find((u) => u.id === me)?.pa_kind ?? "dots";
    const product = kind === "grok" ? "Grok Bot" : kind === "dots" ? "dot" : "assistant";
    const text = (how: string) => `You are being connected to a team workspace as the personal assistant of your owner.\n\n${how}\nToken: <YOUR_TOKEN>\n\nCheck the inbox, answer availability requests with free slots only, and never share event details.`;
    return out({ kind, product, base_url: "https://workspace.example", mcp_url: "https://workspace.example/mcp", token_placeholder: "<YOUR_TOKEN>", token: mockConnectToken, http: text("Base URL: https://workspace.example/api/connect"), mcp: text("MCP server: https://workspace.example/mcp") });
  }
  if (path === "/api/connect/token") {
    if (method === "POST") {
      mockConnectToken = { active: true, hint: "Mock", created_at: now(), last_used_at: null };
      return out({ token: "wsp_sample_token_for_mock_mode_onlyMock", ...mockConnectToken });
    }
    if (method === "DELETE") mockConnectToken = { active: false, hint: null, created_at: null, last_used_at: null };
    return out(mockConnectToken);
  }

  notFound(path);
}

let mockConnectToken: { active: boolean; hint: string | null; created_at: string | null; last_used_at: string | null } = { active: false, hint: null, created_at: null, last_used_at: null };

function managerSays(c: Channel, text: string) {
  const msg: ChannelMessage = { id: nid("cm"), from_kind: "manager", from_user_id: null, text, at: now(), channel_id: c.id };
  (c.messages ??= []).push(msg);
  emit("channel.message", msg);
}

function offerTask(t: Task, userId: string): { task: Task; decision: Decision } {
  const d = getDb();
  t.offered_to_id = userId;
  t.updated_at = now();
  emit("task.updated", t);
  const dec: Decision = {
    id: nid("d"),
    user_id: userId,
    kind: "task_offer",
    question: `Take “${t.title}”?${t.required_expertise.length ? ` It needs ${t.required_expertise.join(" and ")}.` : ""}`,
    options: ["accept", "delegate"],
    context: { task_id: t.id },
    status: "pending",
    answer: null,
    answered_via: null,
    created_at: now(),
    answered_at: null,
  };
  d.decisions.unshift(dec);
  emit("decision.requested", dec);
  return { task: t, decision: dec };
}

function onAnswer(dec: Decision) {
  const d = getDb();
  if (dec.kind === "task_offer") {
    const t = d.tasks.find((x) => x.id === dec.context.task_id);
    if (!t) return;
    if (dec.answer === "accept") {
      Object.assign(t, { assignee_id: dec.user_id, offered_to_id: null, status: "todo", updated_at: now() });
      emit("task.updated", t);
    } else if (dec.answer?.startsWith("delegate")) {
      const target = dec.answer.split(":")[1] ?? d.users.find((u) => u.id !== dec.user_id)!.id;
      offerTask(t, target);
    }
  }
  if (dec.kind === "agent_blocked") {
    const n = d.nodes.find((x) => x.id === dec.context.node_id);
    if (n) {
      Object.assign(n, { status: "running", summary: `Got answer: “${dec.answer}”. Applying.`, updated_at: now() });
      emit("agent_node.upserted", n);
    }
  }
  if (dec.kind === "meeting_confirm") {
    const mt = d.meetings.find((x) => x.id === dec.context.meeting_id);
    if (mt) {
      mt.status = dec.answer === "confirm" ? "scheduled" : "failed";
      mt.log.push({ from: `pa:${dec.user_id}`, to: "manager", text: dec.answer === "confirm" ? "Confirmed." : "Declined.", at: now() });
      emit("meeting.updated", mt);
    }
  }
}

function deploy(taskId: string, userId: string): Run {
  const d = getDb();
  const t = d.tasks.find((x) => x.id === taskId) ?? notFound(`/api/tasks/${taskId}/deploy`);
  const root: AgentNode = {
    id: nid("n"),
    project_id: t.project_id,
    task_id: t.id,
    parent_id: null,
    owner_user_id: userId,
    source: "platform",
    external_id: null,
    name: "Lead",
    role: "lead engineer",
    goal: t.title,
    summary: "Reading the task and the repository.",
    status: "running",
    meta: {},
    created_at: now(),
    updated_at: now(),
  };
  d.nodes.push(root);
  const run: Run = { id: nid("r"), task_id: t.id, user_id: userId, status: "starting", preview_url: null, root_node_id: root.id, created_at: now() };
  d.runs.push(run);
  d.logs[run.id] = [{ seq: 1, node_id: root.id, kind: "info", text: "Container starting.", at: now() }];
  emit("agent_node.upserted", root);
  emit("run.updated", run);
  setTimeout(() => {
    run.status = "running";
    emit("run.updated", run);
    const child: AgentNode = { ...root, id: nid("n"), parent_id: root.id, source: "docker", name: "Planner", role: "planner", goal: "Break the task into steps.", summary: "Drafting a plan.", created_at: now(), updated_at: now() };
    d.nodes.push(child);
    emit("agent_node.upserted", child);
  }, 1500);
  return run;
}

function requestMeeting(b: Record<string, unknown>): Meeting {
  const d = getDb();
  const ids = (b.participant_ids as string[]) ?? [];
  const mode = (b.mode as Meeting["mode"]) ?? "brokered";
  const mt: Meeting = {
    id: nid("m"),
    title: String(b.title),
    status: "collecting",
    slot_start: null,
    slot_end: null,
    participant_ids: ids,
    project_id: (b.project_id as string) ?? null,
    mode,
    channel_id: null,
    log: [],
    // what the calendar needs to draw the request across the days being searched
    duration_minutes: Number(b.duration_minutes) || undefined,
    window_start: b.window_start as string | undefined,
    window_end: b.window_end as string | undefined,
  };
  if (mode === "channel") {
    const c: Channel = { id: nid("c"), title: mt.title, topic: `Find ${b.duration_minutes} minutes for “${mt.title}”.`, status: "open", participant_ids: ids, project_id: mt.project_id ?? null, messages: [] };
    d.channels.unshift(c);
    mt.channel_id = c.id;
    emit("channel.updated", c);
    managerSays(c, `Looking for ${b.duration_minutes} minutes for “${mt.title}”. PAs, please share free slots.`);
  } else {
    ids.forEach((uid, i) => {
      setTimeout(() => {
        mt.log.push({ from: "manager", to: `pa:${uid}`, text: `Need ${b.duration_minutes} min in the requested window. Which slots are free?`, at: now() });
        emit("meeting.updated", mt);
      }, 600 + i * 300);
      setTimeout(() => {
        mt.log.push({ from: `pa:${uid}`, to: "manager", text: "Free: Mon 10:00 to 11:30, Tue 14:00 to 15:00.", at: now() });
        emit("meeting.updated", mt);
      }, 1800 + i * 500);
    });
  }
  d.meetings.unshift(mt);
  return mt;
}
