import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, isMissing } from "./client";
import type { ID, Task, User } from "./types";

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
  users: ["users"] as const,
  projects: ["projects"] as const,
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
      if (!deleted) qc.setQueryData(keys.task(task.id), task);
    },
    [qc],
  );
}

export function sortByPosition(a: Task, b: Task) {
  return a.position - b.position || a.created_at.localeCompare(b.created_at);
}
