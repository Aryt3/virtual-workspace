// Mirrors docs/CONTRACT.md and backend/app/core/models.py. Keep field names identical to the API.
// Timestamps are ISO strings (core `to_dict` calls isoformat()).

export type ID = string;
export type ISODate = string;

// ---- core tables -------------------------------------------------------

export type PaKind = "builtin" | "dots" | "grok";

export interface User {
  id: ID;
  name: string;
  username?: string | null; // accounts created before sign-up existed have none
  email: string;
  expertise: string[];
  phone_number: string | null;
  timezone: string;
  work_start: string; // "HH:MM" local
  work_end: string;
  pa_kind: PaKind;
  pa_config: Record<string, unknown>;
  created_at: ISODate;
}

export interface UserIn {
  name: string;
  email: string;
  expertise?: string[];
  phone_number?: string | null;
  timezone?: string;
  work_start?: string;
  work_end?: string;
  pa_kind?: PaKind;
  pa_config?: Record<string, unknown>;
}

// `pa_config.reply_timeout_seconds`: how long an outside assistant (dots/grok) may take before the workspace
// answers for its owner (default 60).

export type UserPatch = Partial<Omit<UserIn, "email">>;

// ---- auth -----------------------------------------------------------------

export interface AuthConfig {
  dev_mode: boolean;
  demo_users: { id: ID; name: string; expertise: string[] }[]; // dev mode only: one-click login
  min_password: number;
  invite_required?: boolean; // sign-up asks for a code
}

export interface AuthResult {
  token: string;
  user: User;
}

export interface Project {
  id: ID;
  name: string;
  client: string;
  description: string;
  repo_url: string | null;
  created_at: ISODate;
}

export const TASK_STATUSES = ["backlog", "todo", "in_progress", "review", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface Task {
  id: ID;
  project_id: ID;
  title: string;
  description: string;
  status: TaskStatus;
  position: number;
  assignee_id: ID | null;
  offered_to_id: ID | null;
  required_expertise: string[];
  created_at: ISODate;
  updated_at: ISODate;
}

/** GET /api/tasks/{id}/candidates: people ranked for a task (most matching skills, then fewest open tasks). */
export interface Candidate {
  user: User;
  overlap: number;
  open_tasks: number;
  delegated: boolean; // already passed this task on; the backend will not offer it to them again
}

export interface TaskPatch {
  title?: string;
  description?: string;
  status?: TaskStatus;
  position?: number;
  assignee_id?: ID | null;
  required_expertise?: string[];
}

export const NODE_STATUSES = ["pending", "running", "waiting", "done", "failed", "stopped"] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];
export type NodeSource = "platform" | "docker" | "pa" | "dots" | "grok" | "external";

export interface AgentNode {
  id: ID;
  project_id: ID | null;
  task_id: ID | null;
  parent_id: ID | null;
  owner_user_id: ID | null;
  source: NodeSource | string;
  external_id: string | null;
  name: string;
  role: string;
  goal: string;
  summary: string;
  status: NodeStatus;
  meta: Record<string, unknown>;
  created_at: ISODate;
  updated_at: ISODate;
  depth?: number; // present on GET /api/tasks/{id}/tree
}

export type DecisionKind = "task_offer" | "meeting_confirm" | "agent_blocked" | string;
export type DecisionStatus = "pending" | "answered" | "expired";

export interface Decision {
  id: ID;
  user_id: ID;
  kind: DecisionKind;
  question: string;
  options: string[]; // empty = free text
  context: Record<string, unknown> & { task_id?: ID; meeting_id?: ID; run_id?: ID; node_id?: ID };
  status: DecisionStatus;
  answer: string | null;
  answered_via: string | null;
  created_at: ISODate;
  answered_at: ISODate | null;
}

// ---- execution module ---------------------------------------------------

export type RunStatus = "starting" | "running" | "waiting" | "paused" | "done" | "failed" | "stopped";

export interface Run {
  id: ID;
  task_id: ID;
  user_id: ID;
  status: RunStatus;
  preview_url: string | null;
  root_node_id: ID | null;
  created_at: ISODate;
  project_id?: ID;
  error?: string | null; // why a failed run failed
  updated_at?: ISODate;
  finished_at?: ISODate | null;
  /** The run's container is still up: its preview answers and, when finished, the lead can still be messaged. */
  preview_live?: boolean;
  /** How many agents the run has, and how many per status. A paused agent is counted under `paused`. */
  agent_count?: number;
  agent_counts?: Record<string, number>;
  /** Written by the demo seed: agents and a log, but nothing running behind them. It cannot be paused or messaged. */
  demo?: boolean;
}

export interface RunLogEntry {
  seq: number;
  node_id: ID | null;
  kind: string;
  text: string;
  at: ISODate;
  run_id?: ID; // present on live `run.log` events, not in GET /api/runs/{id}/log
}

export interface TreeResponse {
  nodes: AgentNode[];
}

export interface SharedView {
  task: Task;
  run: Run | null;
  nodes: AgentNode[];
  people?: { id: ID; name: string }[]; // names only: an outsider gets no emails or phone numbers
}

// ---- pa module ----------------------------------------------------------

export type MeetingStatus = "collecting" | "confirming" | "scheduled" | "failed";
export type MeetingMode = "brokered" | "channel";

// `from` / `to` are display labels: "Temporary manager", "All PAs", "Project manager", or "<User name>'s PA".
export type MeetingLogKind = "request" | "availability" | "note" | "proposal" | "reply" | "confirm" | "summary";

export interface MeetingLogEntry {
  from: string;
  to: string;
  text: string;
  at: ISODate;
  kind?: MeetingLogKind | string;
  data?: MeetingLogData; // the same statement in typed form, when the backend sent it
}

/** Typed form of a log entry: free ranges, the proposed or booked slot, a PA's yes or no. Never event details. */
export interface MeetingLogData {
  user_id?: ID; // whose PA is speaking
  slots?: { start: ISODate; end: ISODate; preferred: boolean }[]; // availability; preferred = inside working hours
  slot?: { start: ISODate; end: ISODate }; // proposal, confirm
  accepted?: boolean; // reply
  decided_by?: "pa" | "human" | "timeout";
}

/** Room mode: the manager is waiting for people to weigh in before it proposes. */
export interface MeetingDiscussion {
  until: ISODate;
  seconds: number;
  ready_user_ids: ID[]; // who has spoken in the room since the meeting was requested
}

export interface Meeting {
  id: ID;
  title: string;
  status: MeetingStatus;
  slot_start: ISODate | null;
  slot_end: ISODate | null;
  participant_ids: ID[];
  log: MeetingLogEntry[];
  mode?: MeetingMode;
  channel_id?: ID | null;
  project_id?: ID | null;
  organizer_id?: ID;
  summary?: string; // the manager's closing note, once scheduled or failed
  note?: string;
  duration_minutes?: number;
  window_start?: ISODate;
  window_end?: ISODate;
  manager_node_id?: ID | null;
  created_at?: ISODate;
  updated_at?: ISODate;
  discussion?: MeetingDiscussion | null;
}

export interface MeetingIn {
  title: string;
  duration_minutes: number;
  participant_ids: ID[];
  window_start: ISODate;
  window_end: ISODate;
  project_id?: ID;
  mode?: MeetingMode;
}

/** GET /api/pa/availability: busy ranges per person, nothing else. */
export interface Availability {
  start: ISODate;
  end: ISODate;
  busy: Record<ID, { start: ISODate; end: ISODate }[]>;
}

/** GET /api/pa/calendar/{user_id}: one of my own events. Only the owner can read these. */
export interface CalendarEvent {
  id: ID;
  user_id: ID;
  title: string;
  start: ISODate;
  end: ISODate;
  attendees: string[];
  notes: string;
  source: string; // user | seed | meeting
  meeting_id: ID | null; // set when a scheduled meeting wrote this event
}

export interface CalendarEventIn {
  title: string;
  start: ISODate;
  end: ISODate;
  attendees?: string[];
  notes?: string;
}

export interface MemoryEntry {
  id: ID;
  kind: string; // meeting | meeting_failed | channel
  meeting_id?: ID | null;
  text: string;
  created_at: ISODate;
}

export interface PaChatReply {
  reply: string;
  meeting_ids: ID[]; // meetings the PA started while answering
  tools_used: string[];
  at?: ISODate;
}

export type ChannelStatus = "open" | "resolved";
export type ChannelSpeaker = "manager" | "pa" | "human";

export interface ChannelMessage {
  id: ID;
  from_kind: ChannelSpeaker;
  from_user_id: ID | null; // for "pa": whose PA is speaking
  text: string;
  at: ISODate;
  channel_id?: ID; // set on `channel.message` events
}

export interface Channel {
  id: ID;
  title: string;
  topic: string;
  status: ChannelStatus;
  participant_ids: ID[];
  project_id: ID | null;
  meeting_id?: ID | null; // set when the room was opened to schedule one meeting
  summary?: string;
  created_at?: ISODate;
  messages?: ChannelMessage[]; // only on GET /api/pa/channels/{id} (and POST); lists and events leave it out
}

export interface ChannelIn {
  title: string;
  topic: string;
  participant_ids: ID[];
  project_id?: ID;
}

// ---- phone module -------------------------------------------------------

export interface PhoneStatus {
  number: string | null;
  number_id?: string | null;
  agent_id: string | null;
  spent_today_usd: number;
  daily_cap_usd: number;
  remaining_today_usd?: number;
  enabled: boolean;
  webhook_signed?: boolean;
  prices_usd?: { sms_segment: number; call_minute: number };
}

// ---- live events --------------------------------------------------------

export type Topic = "global" | `project:${string}` | `task:${string}` | `user:${string}`;

export type LiveEvent =
  | { type: "task.created" | "task.updated" | "task.deleted"; topic: string; data: Task }
  | { type: "project.created"; topic: string; data: Project }
  | { type: "agent_node.upserted"; topic: string; data: AgentNode }
  | { type: "decision.requested" | "decision.answered"; topic: string; data: Decision }
  | { type: "run.updated"; topic: string; data: Run }
  | { type: "run.log"; topic: string; data: RunLogEntry }
  | { type: "meeting.updated"; topic: string; data: Meeting }
  | { type: "channel.message"; topic: string; data: ChannelMessage & { channel_id: ID } }
  | { type: "channel.updated"; topic: string; data: Channel }
  | { type: "user.created" | "user.updated"; topic: string; data: User };

export type LiveEventType = LiveEvent["type"];
