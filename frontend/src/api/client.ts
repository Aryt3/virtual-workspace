import { mockEnabled, mockRequest } from "@/mock";
import type {
  AgentNode,
  AuthConfig,
  AuthResult,
  Availability,
  CalendarEvent,
  CalendarEventIn,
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

// ---- session token -------------------------------------------------------
// One login token per browser, in localStorage. `session.tsx` is the only writer; this module reads it for
// every request and tells subscribers (the session and the live stream) when it changes.

const TOKEN_KEY = "vw.token";
const tokenListeners = new Set<() => void>();

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  tokenListeners.forEach((l) => l());
}
export function onTokenChange(listener: () => void): () => void {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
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
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(API_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "Cannot reach the workspace. Check your connection and try again.", path);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* not json */
    }
    // An expired or revoked session: drop the token, which sends the user to the sign-in page.
    // Signing in answers 401 for a wrong password; that is not a dead session.
    const credentialCheck = path === "/api/auth/login" || path === "/api/auth/password";
    if (res.status === 401 && token && !credentialCheck && getToken() === token) setToken(null);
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
  // auth
  authConfig: () => request<AuthConfig>("GET", "/api/auth/config"),
  signup: (body: { username: string; password: string; name: string; email?: string; invite_code?: string }) =>
    request<AuthResult>("POST", "/api/auth/signup", body),
  login: (body: { username: string; password: string }) => request<AuthResult>("POST", "/api/auth/login", body),
  devLogin: (user_id: ID) => request<AuthResult>("POST", "/api/auth/dev-login", { user_id }),
  me: () => request<User>("GET", "/api/auth/me"),
  changePassword: (body: { current_password: string; new_password: string }) =>
    request<{ token: string }>("POST", "/api/auth/password", body),
  logout: () => request<unknown>("POST", "/api/auth/logout"),

  // core
  users: () => request<User[]>("GET", "/api/users"),
  createUser: (body: UserIn) => request<User>("POST", "/api/users", body),
  patchUser: (id: ID, body: UserPatch) => request<User>("PATCH", `/api/users/${id}`, body),
  seed: () => request<{ project: Project }>("POST", "/api/dev/seed"),
  /** Fake calendars for every user who has none yet (pa module), plus manager notes and one booked meeting for the project. */
  seedCalendars: (project_id?: ID) => request<unknown>("POST", "/api/pa/seed", { project_id }),
  /** A finished and a waiting demo run for the seeded project (execution module). No container, no model call. */
  seedRuns: () => request<unknown>("POST", "/api/dev/seed/runs"),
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
  runs: (user_id: ID | undefined, active = true, project_id?: ID) =>
    request<Run[]>("GET", `/api/runs${q({ user_id, active, project_id })}`),
  run: (id: ID) => request<Run>("GET", `/api/runs/${id}`),
  /** Null for a task that was never deployed. */
  taskRun: (taskId: ID) => request<Run | null>("GET", `/api/tasks/${taskId}/run`),
  runAction: (id: ID, action: "pause" | "resume" | "stop") => request<Run>("POST", `/api/runs/${id}/${action}`),
  runMessage: (id: ID, text: string) => request<unknown>("POST", `/api/runs/${id}/message`, { text }),
  runLog: (id: ID, after?: number) => request<RunLogEntry[]>("GET", `/api/runs/${id}/log${q({ after })}`),
  tree: (taskId: ID, depth?: number) => request<TreeResponse>("GET", `/api/tasks/${taskId}/tree${q({ depth })}`),
  share: (taskId: ID) => request<{ token: string }>("POST", `/api/tasks/${taskId}/share`),
  // A share link reads only these three: they need no login, the token is the access.
  shared: (token: string) => request<SharedView>("GET", `/api/shared/${token}`),
  sharedLog: (token: string, after?: number) =>
    request<RunLogEntry[]>("GET", `/api/shared/${token}/log${q({ after })}`),
  sharedEventsUrl: (token: string) => `${API_URL}/api/shared/${token}/events`,

  // pa
  meetings: (project_id?: ID) => request<Meeting[]>("GET", `/api/pa/meetings${q({ project_id })}`),
  meeting: (id: ID) => request<Meeting>("GET", `/api/pa/meetings/${id}`),
  requestMeeting: (body: MeetingIn) => request<Meeting>("POST", "/api/pa/meetings", body),
  /** Room mode: end the wait for remarks so the manager proposes now. */
  meetingGoAhead: (id: ID) => request<Meeting>("POST", `/api/pa/meetings/${id}/go-ahead`),
  paChat: (message: string, project_id?: ID) =>
    request<PaChatReply>("POST", "/api/pa/chat", { message, project_id }),
  /** Busy time only, never event details: what the team calendar may show about colleagues. */
  availability: (user_ids: ID[], start: string, end: string) =>
    request<Availability>("GET", `/api/pa/availability${q({ user_ids: user_ids.join(","), start, end })}`),
  /** My own calendar in full detail. Owner only: asking for someone else's answers 403. */
  calendar: (userId: ID, start: string, end: string) =>
    request<CalendarEvent[]>("GET", `/api/pa/calendar/${userId}${q({ start, end })}`),
  createCalendarEvent: (userId: ID, body: CalendarEventIn) =>
    request<CalendarEvent>("POST", `/api/pa/calendar/${userId}/events`, body),
  /** Change my own event. One that a scheduled meeting wrote answers 409: it follows the meeting. */
  patchCalendarEvent: (userId: ID, eventId: ID, body: Partial<CalendarEventIn>) =>
    request<CalendarEvent>("PATCH", `/api/pa/calendar/${userId}/events/${eventId}`, body),
  deleteCalendarEvent: (userId: ID, eventId: ID) =>
    request<unknown>("DELETE", `/api/pa/calendar/${userId}/events/${eventId}`),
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

export type { AgentNode };
