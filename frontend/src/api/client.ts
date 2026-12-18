import { mockEnabled, mockRequest } from "../mock";
import type {
  AgentNode,
  Candidate,
  Channel,
  ChannelIn,
  ChannelMessage,
  Decision,
  ID,
  Meeting,
  MeetingIn,
  MemoryEntry,
  PaChatReply,
  PhoneStatus,
  Project,
  Run,
  RunLogEntry,
  SharedView,
  Task,
  TaskPatch,
  TaskStatus,
  TreeResponse,
  User,
  UserIn,
  UserPatch,
} from "./types";

export const API_URL: string = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8000";

const USER_KEY = "workbench.userId";

export function getUserId(): string | null {
  return localStorage.getItem(USER_KEY);
}
export function setUserId(id: string | null): void {
  if (id) localStorage.setItem(USER_KEY, id);
  else localStorage.removeItem(USER_KEY);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public path: string,
  ) {
    super(message);
  }
}

/** True when the endpoint does not exist (yet): the module is not running on this backend. */
export function isMissing(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 0);
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

export async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  if (mockEnabled()) return mockRequest<T>(method, path, body);
  const headers: Record<string, string> = {};
  const uid = getUserId();
  if (uid) headers["X-User-Id"] = uid;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(API_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, `Cannot reach the backend at ${API_URL}`, path);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, detail, path);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const q = (params: Record<string, string | number | boolean | undefined | null>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : "";
};

// ---- endpoints, grouped by module, exactly as in docs/CONTRACT.md -------

export const api = {
  // core
  users: () => request<User[]>("GET", "/api/users"),
  createUser: (body: UserIn) => request<User>("POST", "/api/users", body),
  patchUser: (id: ID, body: UserPatch) => request<User>("PATCH", `/api/users/${id}`, body),
  seed: () => request<unknown>("POST", "/api/dev/seed"),
  /** Fake calendars for every user who has none yet (pa module), so PAs have something to answer from. */
  seedCalendars: () => request<unknown>("POST", "/api/pa/seed", {}),
  decisions: (user_id: ID, status?: string) => request<Decision[]>("GET", `/api/decisions${q({ user_id, status })}`),
  answerDecision: (id: ID, answer: string) => request<Decision>("POST", `/api/decisions/${id}/answer`, { answer }),

  // board
  projects: () => request<Project[]>("GET", "/api/projects"),
  project: (id: ID) => request<Project>("GET", `/api/projects/${id}`),
  createProject: (body: { name: string; client?: string; description?: string; repo_url?: string }) =>
    request<Project>("POST", "/api/projects", body),
  tasks: (projectId: ID) => request<Task[]>("GET", `/api/projects/${projectId}/tasks`),
  createTask: (
    projectId: ID,
    body: { title: string; description?: string; status?: TaskStatus; required_expertise?: string[] },
  ) => request<Task>("POST", `/api/projects/${projectId}/tasks`, body),
  task: (id: ID) => request<Task>("GET", `/api/tasks/${id}`),
  patchTask: (id: ID, body: TaskPatch) => request<Task>("PATCH", `/api/tasks/${id}`, body),
  deleteTask: (id: ID) => request<unknown>("DELETE", `/api/tasks/${id}`),
  userTasks: (userId: ID) => request<Task[]>("GET", `/api/users/${userId}/tasks`),
  plan: (projectId: ID, brief: string) => request<Task[]>("POST", `/api/projects/${projectId}/plan`, { brief }),
  offer: (taskId: ID, body: { user_id?: ID; channels?: string[] }) =>
    request<{ task: Task; decision: Decision }>("POST", `/api/tasks/${taskId}/offer`, body),
  candidates: (taskId: ID) => request<Candidate[]>("GET", `/api/tasks/${taskId}/candidates`),

  // execution
  deploy: (taskId: ID) => request<Run>("POST", `/api/tasks/${taskId}/deploy`),
  runs: (user_id: ID, active = true) => request<Run[]>("GET", `/api/runs${q({ user_id, active })}`),
  run: (id: ID) => request<Run>("GET", `/api/runs/${id}`),
  taskRun: (taskId: ID) => request<Run>("GET", `/api/tasks/${taskId}/run`),
  runAction: (id: ID, action: "pause" | "resume" | "stop") => request<Run>("POST", `/api/runs/${id}/${action}`),
  runMessage: (id: ID, text: string) => request<unknown>("POST", `/api/runs/${id}/message`, { text }),
  runLog: (id: ID, after?: number) => request<RunLogEntry[]>("GET", `/api/runs/${id}/log${q({ after })}`),
  tree: (taskId: ID, depth?: number) => request<TreeResponse>("GET", `/api/tasks/${taskId}/tree${q({ depth })}`),
  share: (taskId: ID) => request<{ token: string }>("POST", `/api/tasks/${taskId}/share`),
  shared: (token: string) => request<SharedView>("GET", `/api/shared/${token}`),

  // pa
  meetings: (project_id?: ID) => request<Meeting[]>("GET", `/api/pa/meetings${q({ project_id })}`),
  meeting: (id: ID) => request<Meeting>("GET", `/api/pa/meetings/${id}`),
  requestMeeting: (body: MeetingIn) => request<Meeting>("POST", "/api/pa/meetings", body),
  paChat: async (message: string): Promise<PaChatReply> => {
    const raw = await request<unknown>("POST", "/api/pa/chat", { message });
    return normalisePaReply(raw);
  },
  memory: (projectId: ID) => request<MemoryEntry[]>("GET", `/api/projects/${projectId}/memory`),
  channels: (params: { project_id?: ID; user_id?: ID }) => request<Channel[]>("GET", `/api/pa/channels${q(params)}`),
  channel: (id: ID) => request<Channel>("GET", `/api/pa/channels/${id}`),
  createChannel: (body: ChannelIn) => request<Channel>("POST", "/api/pa/channels", body),
  postChannelMessage: (id: ID, text: string) =>
    request<ChannelMessage>("POST", `/api/pa/channels/${id}/messages`, { text }),

  // phone
  phoneStatus: () => request<PhoneStatus>("GET", "/api/phone/status"),
  phoneTest: (user_id: ID, mode: "sms" | "call") => request<unknown>("POST", "/api/phone/test", { user_id, mode }),
};

/** The contract leaves the PA chat response open; accept {reply}, {text}, {message} or a plain string. */
function normalisePaReply(raw: unknown): PaChatReply {
  if (typeof raw === "string") return { reply: raw };
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const reply = [r.reply, r.text, r.message, r.answer].find((v) => typeof v === "string") as string | undefined;
    return { reply: reply ?? JSON.stringify(raw), meeting: (r.meeting as Meeting | undefined) ?? null };
  }
  return { reply: "" };
}

export type { AgentNode };
