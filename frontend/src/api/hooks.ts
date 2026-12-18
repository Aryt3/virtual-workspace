import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, isMissing } from "./client";
import type { Decision, ID, Run, Task, User } from "./types";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A missing endpoint means the module is not running here: show the empty state, do not hammer it.
      retry: (count, err) => !isMissing(err) && count < 2,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

export const keys = {
  me: ["me"] as const,
  authConfig: ["authConfig"] as const,
  run: (id: ID) => ["run", id] as const,
  history: (pid: ID) => ["runs", "history", pid] as const,
  projectRuns: ["runs", "all"] as const,
  users: ["users"] as const,
  projects: ["projects"] as const,
  moveTask: (pid: ID) => ["move-task", pid] as const,
  tasks: (pid: ID) => ["tasks", pid] as const,
  task: (tid: ID) => ["task", tid] as const,
  inbox: (uid: ID) => ["decisions", uid, "pending"] as const,
  runs: (uid: ID) => ["runs", uid] as const,
  userTasks: (uid: ID) => ["userTasks", uid] as const,
  taskRun: (tid: ID) => ["taskRun", tid] as const,
  log: (rid: ID) => ["log", rid] as const,
  tree: (tid: ID) => ["tree", tid] as const,
  meetings: (pid: ID | undefined) => ["meetings", pid ?? "all"] as const,
  channels: (uid: ID) => ["channels", uid] as const,
  channel: (cid: ID) => ["channel", cid] as const,
  memory: (pid: ID) => ["memory", pid] as const,
  calendar: (uid: ID, start: string, end: string) => ["calendar", uid, start, end] as const,
  availability: (uids: ID[], start: string, end: string) => ["availability", uids.join(","), start, end] as const,
  phone: ["phone"] as const,
};

export function useUsers() {
  return useQuery({ queryKey: keys.users, queryFn: api.users });
}

export function useUserMap(): Map<ID, User> {
  const { data } = useUsers();
  return new Map((data ?? []).map((u) => [u.id, u]));
}

export function useProjects() {
  return useQuery({ queryKey: keys.projects, queryFn: api.projects });
}

/** One task: from a cached board when there is one (instant), else GET /api/tasks/{id}. */
export function useTask(taskId: ID | undefined) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.task(taskId ?? ""),
    enabled: !!taskId,
    queryFn: () => api.task(taskId!),
    initialData: () => {
      for (const [, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) {
        const hit = list?.find((t) => t.id === taskId);
        if (hit) return hit;
      }
      return undefined;
    },
    retry: (count, err) => !isMissing(err) && count < 2,
  });
}

/** Apply a task dict from the API or a live event to every cache that holds tasks. */
export function useApplyTask() {
  const qc = useQueryClient();
  return useCallback(
    (task: Task, deleted = false) => {
      qc.setQueryData<Task[]>(keys.tasks(task.project_id), (list) => {
        if (!list) return list;
        const rest = list.filter((t) => t.id !== task.id);
        return deleted ? rest : [...rest, task];
      });
      if (deleted) void qc.invalidateQueries({ queryKey: keys.task(task.id) });
      else qc.setQueryData(keys.task(task.id), task);
    },
    [qc],
  );
}

export function sortByPosition(a: Task, b: Task) {
  return a.position - b.position || a.created_at.localeCompare(b.created_at);
}

// ---- inbox and runs ------------------------------------------------------------
// The shell keeps these caches live (shell/useShellLive.ts); pages only read them.

/** My pending decisions, newest first. */
export function useInbox(userId: ID) {
  return useQuery({ queryKey: keys.inbox(userId), queryFn: () => api.decisions(userId, "pending") });
}

/** Answer a decision. It leaves the inbox at once and comes back if the request fails. */
export function useAnswerDecision(decision: Decision) {
  const qc = useQueryClient();
  const key = keys.inbox(decision.user_id);
  return useMutation({
    mutationFn: (answer: string) => api.answerDecision(decision.id, answer),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData<Decision[]>(key, (list = []) => list.filter((d) => d.id !== decision.id));
    },
    onError: () => {
      // Another answer or a new request may have arrived in the meantime.
      qc.setQueryData<Decision[]>(key, (list = []) => list.some((d) => d.id === decision.id)
        ? list : [decision, ...list].sort((a, b) => b.created_at.localeCompare(a.created_at)));
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export const isActiveRun = (r: Pick<Run, "status"> | null | undefined) =>
  !!r && !["done", "failed", "stopped"].includes(r.status);

/**
 * The one count of agents shown outside the tree: the agents of a run that are active right now, which means
 * running or waiting on a person. Queued, paused, finished and failed agents are not active. It reads the run's
 * own `agent_counts`, which `run.updated` keeps current, so no tree has to be loaded. A run that is starting or
 * running always has its lead at work, also before the first count arrives.
 */
export function activeAgents(run: Pick<Run, "status" | "agent_counts">): number {
  if (!isActiveRun(run) || run.status === "paused") return 0;
  const counts = run.agent_counts ?? {};
  const busy = (counts.running ?? 0) + (counts.waiting ?? 0);
  return Math.max(busy, run.status === "starting" || run.status === "running" ? 1 : 0);
}

/** "7 agents in 2 runs": active agents first, and runs called runs. Empty when no run is active. */
export function agentsInRuns(runs: Pick<Run, "status" | "agent_counts">[]): string {
  const live = runs.filter(isActiveRun);
  if (live.length === 0) return "";
  const agents = live.reduce((sum, r) => sum + activeAgents(r), 0);
  return `${agents} ${agents === 1 ? "agent" : "agents"} in ${live.length} ${live.length === 1 ? "run" : "runs"}`;
}

/** Every active run, across users. */
export function useActiveRuns() {
  return useQuery({ queryKey: keys.projectRuns, queryFn: () => api.runs(undefined, true) });
}

export function firstName(u: Pick<User, "name"> | null | undefined) {
  return u?.name.split(" ")[0] ?? "Someone";
}
