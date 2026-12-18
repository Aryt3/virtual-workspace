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
import { goLiveOutcome, makeFixtures, sampleBusy } from "./fixtures";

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

/** The fields the backend derives for a run: agent counts from the task's tree. */
function runOut(run: Run): Run {
  const counts: Record<string, number> = {};
  const latest = getDb().runs.findLast((r) => r.task_id === run.task_id);
  const nodes = getDb().nodes.filter((n) => n.task_id === run.task_id && (n.meta.run_id ?? latest?.id) === run.id);
  for (const n of nodes) {
    const s = n.status === "waiting" && n.meta?.activity === "Paused" ? "paused" : n.status;
    counts[s] = (counts[s] ?? 0) + 1;
  }
  const live = !!run.preview_url && run.status !== "stopped";
  return { ...run, preview_live: live, agent_count: nodes.length, agent_counts: counts };
}

function emit(type: LiveEvent["type"], data: unknown, broadcast = true) {
  if (type === "run.updated") data = runOut(data as Run);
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
  // The sample room meeting that is waiting for remarks proposes when its countdown ends.
  for (const mt of getDb().meetings) if (mt.discussion) setTimeout(() => proposeInRoom(mt), Math.max(0, Date.parse(mt.discussion.until) - Date.now()));
  let tick = 0;
  setInterval(() => {
    const d = getDb();
    const ids = Object.keys(LINES);
    const nodeId = ids[tick % ids.length];
    const node = d.nodes.find((n) => n.id === nodeId);
    tick++;
    if (!node || node.status !== "running") return;
    const run = d.runs.find((r) => r.id === node.meta.run_id);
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
  if ((r = m(/^\/api\/tasks\/([^/]+)\/(offer|candidates)$/))) {
    const t = d.tasks.find((x) => x.id === r![1]) ?? notFound(path);
    const ranked = candidates(t);
    if (r[2] === "candidates") return out(ranked);
    const target = ranked.find((c) => !c.delegated && (!b.user_id || c.user.id === b.user_id));
    if (!target) throw new ApiError(409, "No eligible teammate", path);
    return out(offerTask(t, target.user.id));
  }

  // execution
  if ((r = m(/^\/api\/tasks\/([^/]+)\/deploy$/))) return out(deploy(r[1], me));
  if (path === "/api/runs") {
    const uid = params.get("user_id");
    const active = params.get("active") === "true";
    return out(
      d.runs
        .filter((x) => (!uid || x.user_id === uid) && (!active || !["done", "failed", "stopped"].includes(x.status)))
        .map(runOut),
    );
  }
  if ((r = m(/^\/api\/runs\/([^/]+)$/))) return out(runOut(d.runs.find((x) => x.id === r![1]) ?? notFound(path)));
  if ((r = m(/^\/api\/tasks\/([^/]+)\/run$/))) {
    const runs = d.runs.filter((x) => x.task_id === r![1]);
    return out(runs.length ? runOut(runs[runs.length - 1]!) : null);
  }
  if ((r = m(/^\/api\/runs\/([^/]+)\/(pause|resume|stop)$/))) {
    const run = d.runs.find((x) => x.id === r![1]) ?? notFound(path);
    const action = r[2];
    run.status = action === "pause" ? "paused" : action === "resume" ? "running" : "stopped";
    if (action === "stop") {
      run.finished_at = now();
      for (const decision of d.decisions) {
        if (decision.context.run_id === run.id && decision.status === "pending") decision.status = "expired";
      }
    }
    const updateNodes = () => {
      if (action === "pause" && run.status !== "paused") return;
      for (const node of d.nodes.filter((n) => n.meta.run_id === run.id)) {
        if (action === "pause" && node.status === "running") {
          node.status = "waiting";
          node.meta.activity = "Paused";
        } else if (action === "resume" && node.meta.activity === "Paused") {
          node.status = "running";
          delete node.meta.activity;
        } else if (action === "stop" && ["running", "waiting", "pending"].includes(node.status)) {
          node.status = "stopped";
          delete node.meta.activity;
        } else continue;
        emit("agent_node.upserted", node);
      }
      emit("run.updated", run);
    };
    // Simulate the step boundary separately from acknowledgement of the pause request.
    if (action === "pause") {
      emit("run.updated", run);
      setTimeout(updateNodes, 900);
    } else updateNodes();
    return out(runOut(run));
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
    const run = d.runs.findLast((x) => x.task_id === t.id) ?? null;
    return out({ task: t, run: run && runOut(run), nodes: d.nodes.filter((n) => n.task_id === t.id), people: d.users.map(({ id, name }) => ({ id, name })) });
  }
  if ((r = m(/^\/api\/shared\/mock-([^/]+)\/log$/))) {
    const run = d.runs.findLast((x) => x.task_id === r![1]);
    return out(run ? (d.logs[run.id] ?? []) : []);
  }

  // pa
  if (path === "/api/pa/availability") {
    // Busy blocks only, on weekdays, leaving the same stretches free for everyone (see fixtures.ts).
    const start = new Date(params.get("start") ?? now());
    const end = new Date(params.get("end") ?? now());
    const busy: Record<string, { start: string; end: string }[]> = {};
    (params.get("user_ids") ?? "").split(",").filter(Boolean).forEach((uid, i) => (busy[uid] = sampleBusy(uid, i, start.getTime(), end.getTime())));
    return out({ start: start.toISOString(), end: end.toISOString(), busy });
  }
  if ((r = m(/^\/api\/pa\/calendar\/([^/]+)$/))) {
    // Owner only, like the real route.
    if (r[1] !== me) throw new ApiError(403, "A calendar is visible to its owner only", path);
    const [from, to] = [Date.parse(params.get("start") ?? "") || 0, Date.parse(params.get("end") ?? "") || Infinity];
    return out(d.calendar.filter((e) => e.user_id === me && Date.parse(e.end) > from && Date.parse(e.start) < to));
  }
  if ((r = m(/^\/api\/pa\/calendar\/([^/]+)\/events\/([^/]+)$/)) && (method === "PATCH" || method === "DELETE")) {
    if (r[1] !== me) throw new ApiError(403, "A calendar is visible to its owner only", path);
    const e = d.calendar.find((x) => x.id === r![2] && x.user_id === me) ?? notFound(path);
    if (e.meeting_id) throw new ApiError(409, "This event belongs to a scheduled meeting and cannot be changed here", path);
    if (method === "DELETE") {
      d.calendar = d.calendar.filter((x) => x !== e);
      return out({ ok: true });
    }
    for (const k of ["title", "start", "end", "notes"] as const) if (typeof b[k] === "string") e[k] = b[k] as string;
    return out(e);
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
  if ((r = m(/^\/api\/pa\/meetings\/([^/]+)\/go-ahead$/))) {
    const mt = d.meetings.find((x) => x.id === r![1]) ?? notFound(path);
    if (mt.discussion) proposeInRoom(mt);
    return out(mt);
  }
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
    const waiting = d.meetings.find((x) => x.channel_id === c.id && x.discussion);
    if (waiting?.discussion) {
      // As on the backend: speaking marks you as heard; the manager answers with its proposal.
      waiting.discussion = { ...waiting.discussion, ready_user_ids: [...new Set([...waiting.discussion.ready_user_ids, me])] };
      emit("meeting.updated", waiting);
    } else if (c.status === "open") setTimeout(() => managerSays(c, "Noted. I will keep that in mind."), 1400);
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

function candidates(task: Task) {
  const { users, tasks, decisions } = getDb();
  const delegated = new Set(decisions.filter((d) => d.context.task_id === task.id && d.answer?.startsWith("delegate")).map((d) => d.user_id));
  const needed = new Set(task.required_expertise.map((tag) => tag.trim().toLowerCase()));
  return users.map((user) => ({
    user,
    overlap: user.expertise.filter((tag) => needed.has(tag.trim().toLowerCase())).length,
    open_tasks: tasks.filter((t) => t.assignee_id === user.id && t.status !== "done").length,
    delegated: delegated.has(user.id),
  })).sort((a, b) => b.overlap - a.overlap || a.open_tasks - b.open_tasks || a.user.name.localeCompare(b.user.name));
}

function offerTask(t: Task, userId: string): { task: Task; decision: Decision } {
  const d = getDb();
  for (const previous of d.decisions) {
    if (previous.kind === "task_offer" && previous.context.task_id === t.id && previous.status === "pending") {
      previous.status = "expired";
      emit("decision.answered", previous);
    }
  }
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
      const target = dec.answer.split(":")[1] ?? candidates(t).find((c) => !c.delegated)?.user.id;
      if (target) offerTask(t, target);
      else {
        t.offered_to_id = null;
        emit("task.updated", t);
      }
    }
  }
  if (dec.kind === "agent_blocked") {
    const n = d.nodes.find((x) => x.id === dec.context.node_id);
    if (n) {
      Object.assign(n, { status: "running", summary: `Got answer: “${dec.answer}”. Applying.`, updated_at: now() });
      delete n.meta.asked_user_id;
      delete n.meta.decision_id;
      emit("agent_node.upserted", n);
      const run = d.runs.find((r) => r.id === dec.context.run_id);
      if (run) emit("run.updated", run);
    }
  }
  if (dec.kind === "meeting_confirm") {
    const mt = d.meetings.find((x) => x.id === dec.context.meeting_id);
    if (mt) {
      const ok = dec.answer === "confirm";
      const who = d.users.find((u) => u.id === dec.user_id)?.name ?? "Someone";
      mt.status = ok ? "scheduled" : "failed";
      mt.log.push({ from: `${who}'s PA`, to: MANAGER, kind: "reply", text: ok ? `${who} confirmed personally.` : `${who} declined this slot.`, at: now(), data: { user_id: dec.user_id, accepted: ok, decided_by: "human" } });
      if (ok && mt.slot_start && mt.slot_end)
        mt.log.push({ from: MANAGER, to: "All PAs", kind: "confirm", text: `Confirmed: "${mt.title}". It is in every calendar.`, at: now(), data: { slot: { start: mt.slot_start, end: mt.slot_end } } });
      if (!ok) mt.slot_start = mt.slot_end = null;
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
  const run: Run = { id: nid("r"), project_id: t.project_id, task_id: t.id, user_id: userId, status: "starting", preview_url: null, root_node_id: root.id, created_at: now() };
  root.meta.run_id = run.id;
  d.runs.push(run);
  d.logs[run.id] = [{ seq: 1, node_id: root.id, kind: "info", text: "Container starting.", at: now() }];
  emit("agent_node.upserted", root);
  emit("run.updated", run);
  setTimeout(() => {
    if (run.status !== "starting") return;
    run.status = "running";
    emit("run.updated", run);
    const child: AgentNode = { ...root, meta: { ...root.meta }, id: nid("n"), parent_id: root.id, source: "docker", name: "Planner", role: "planner", goal: "Break the task into steps.", summary: "Drafting a plan.", created_at: now(), updated_at: now() };
    d.nodes.push(child);
    emit("agent_node.upserted", child);
    emit("run.updated", run); // the run carries its agent counts, like the backend's
  }, 1500);
  return run;
}

// A believable negotiation in the backend's own log shape: request, free time per PA, proposal, answers, booking.
const MANAGER = "Temporary manager";

function requestMeeting(b: Record<string, unknown>): Meeting {
  const d = getDb();
  const ids = (b.participant_ids as string[]) ?? [];
  const mode = (b.mode as Meeting["mode"]) ?? "brokered";
  const minutes = Number(b.duration_minutes ?? 30);
  const name = (uid: string) => d.users.find((u) => u.id === uid)?.name ?? "Someone";
  const mt: Meeting = {
    id: nid("m"),
    title: String(b.title),
    status: "collecting",
    slot_start: null,
    slot_end: null,
    participant_ids: ids,
    project_id: (b.project_id as string) ?? null,
    organizer_id: getToken()?.startsWith("mock:") ? getToken()!.slice(5) : "u-mara",
    duration_minutes: minutes,
    window_start: String(b.window_start ?? now()),
    window_end: String(b.window_end ?? now()),
    created_at: now(),
    mode,
    channel_id: null,
    log: [],
  };
  let room: Channel | null = null;
  if (mode === "channel") {
    room = { id: nid("c"), title: `Scheduling: ${mt.title}`, topic: `Find a time for "${mt.title}".`, status: "open", participant_ids: ids, project_id: mt.project_id ?? null, meeting_id: mt.id, created_at: now(), messages: [] };
    d.channels.unshift(room);
    mt.channel_id = room.id;
    emit("channel.updated", room);
  }
  // Free time on the first two days of the window, a little different per person.
  const day0 = new Date(mt.window_start!).setUTCHours(0, 0, 0, 0) + (new Date(mt.window_start!).getUTCHours() >= 12 ? 86_400_000 : 0);
  const at = (day: number, hour: number, minute = 0) => new Date(day0 + day * 86_400_000 + hour * 3_600_000 + minute * 60_000).toISOString();
  const say = (entry: Meeting["log"][number], speaker?: string, extra = "") => {
    mt.log = [...mt.log, entry];
    emit("meeting.updated", mt);
    if (room && (speaker || entry.from === MANAGER)) {
      const msg: ChannelMessage = { id: nid("cm"), from_kind: speaker ? "pa" : "manager", from_user_id: speaker ?? null, text: entry.text + extra, at: entry.at, channel_id: room.id };
      (room.messages ??= []).push(msg);
      emit("channel.message", msg);
    }
  };
  setTimeout(() => {
    say({ from: MANAGER, to: "All PAs", kind: "request", text: `${name(mt.organizer_id!)} needs "${mt.title}" (${minutes} min) with ${ids.map(name).join(", ")}. Please send free time only, no event details.`, at: now() });
  }, 400);
  ids.forEach((uid, i) => {
    setTimeout(() => {
      const slots = [
        { start: at(0, 13 + (i % 2)), end: at(0, 16), preferred: true },
        { start: at(1, 8), end: at(1, 10 + (i % 3)), preferred: true },
        { start: at(1, 16), end: at(1, 18), preferred: false },
      ];
      say({ from: `${name(uid)}'s PA`, to: MANAGER, kind: "availability", text: `${name(uid)} is free: ${slots.length} windows.`, at: now(), data: { user_id: uid, slots } }, uid);
    }, 1200 + i * 500);
  });
  const propose = () => {
    const slot = { start: at(0, 14), end: at(0, 14, minutes) };
    mt.status = "confirming";
    mt.slot_start = slot.start;
    mt.slot_end = slot.end;
    say({ from: MANAGER, to: "All PAs", kind: "proposal", text: "Proposal 1: the earliest time that works for everyone.", at: now(), data: { slot } });
    ids.forEach((uid, i) =>
      setTimeout(() => say({ from: `${name(uid)}'s PA`, to: MANAGER, kind: "reply", text: `Works for ${name(uid)}.`, at: now(), data: { user_id: uid, accepted: true, decided_by: "pa" } }, uid), 700 + i * 400),
    );
    setTimeout(() => {
      mt.status = "scheduled";
      mt.summary = `"${mt.title}" (${minutes} min) is scheduled. All ${ids.length} PAs accepted the first proposal.`;
      say({ from: MANAGER, to: "All PAs", kind: "confirm", text: `Confirmed: "${mt.title}". It is in every calendar.`, at: now(), data: { slot } });
      say({ from: MANAGER, to: "Project manager", kind: "summary", text: mt.summary, at: now() });
      if (room) {
        room.status = "resolved";
        room.summary = mt.summary;
        emit("channel.updated", room);
      }
    }, 1200 + ids.length * 400);
  };
  const afterFreeTime = 1600 + ids.length * 500;
  if (room) {
    // Room mode waits for the people before proposing, like the backend.
    setTimeout(() => {
      say({ from: MANAGER, to: "All PAs", kind: "note", text: "Everyone's free time is in. If you have a preference, say it here: I will propose in 20 seconds, or sooner once everyone has spoken.", at: now() });
      mt.discussion = { until: new Date(Date.now() + 20_000).toISOString(), seconds: 20, ready_user_ids: [] };
      emit("meeting.updated", mt);
      roomWindows.set(mt.id, propose);
      setTimeout(() => proposeInRoom(mt), 20_000);
    }, afterFreeTime);
  } else setTimeout(propose, afterFreeTime);
  d.meetings.unshift(mt);
  return mt;
}

// Room-mode meetings waiting for remarks -> what to do when the wait ends ("Propose now" or the timer).
const roomWindows = new Map<string, () => void>();

function proposeInRoom(mt: Meeting) {
  if (!mt.discussion) return;
  mt.discussion = null;
  const next = roomWindows.get(mt.id);
  roomWindows.delete(mt.id);
  if (next) return next();
  // The sample meeting that is already waiting when the page loads.
  const d = getDb();
  const room = d.channels.find((c) => c.id === mt.channel_id);
  const { slot, label, wish } = goLiveOutcome;
  const post = (text: string, kind: string, data?: Meeting["log"][number]["data"]) => {
    mt.log = [...mt.log, { from: MANAGER, to: "All PAs", kind, text, at: now(), data }];
    emit("meeting.updated", mt);
    if (room) managerSays(room, text);
  };
  mt.status = "confirming";
  mt.slot_start = slot.start;
  mt.slot_end = slot.end;
  post(`Proposal 1: ${label}. ${wish}, before the deploy, as Tomasz asked.`, "proposal", { slot });
  setTimeout(() => {
    mt.status = "scheduled";
    mt.summary = `"Payments go-live check" is scheduled for ${label}. Tomasz asked for a time before the deploy.`;
    post(`Confirmed: "Payments go-live check" on ${label}. It is in every calendar.`, "confirm", { slot });
    if (room) {
      room.status = "resolved";
      room.summary = mt.summary;
      emit("channel.updated", room);
    }
  }, 1500);
}
