import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { keys, useApplyTask } from "@/api/hooks";
import type { AgentNode, ID, Run, RunLogEntry } from "@/api/types";
import { latestAttempt } from "@/lib/run-status";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";

/** Live state for one task: its run, log and agent tree. Shared by the signed-in and the read-only view. */
export function useTaskLive(
  taskId: ID,
  initial?: { run: Run | null; nodes: AgentNode[] },
  /** The share link reads everything through /api/shared/{token}: it passes its own loaders here. */
  shared?: { view: () => Promise<{ run: Run | null; nodes: AgentNode[] }>; log: () => Promise<RunLogEntry[]> },
) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  const run = useQuery({
    queryKey: keys.taskRun(taskId),
    queryFn: async () => {
      if (shared) return (await shared.view()).run;
      return api.taskRun(taskId); // null: no run yet
    },
    initialData: initial ? initial.run : undefined,
  });
  const tree = useQuery({
    queryKey: keys.tree(taskId),
    queryFn: async () => (shared ? { nodes: (await shared.view()).nodes } : api.tree(taskId)),
    initialData: initial ? { nodes: initial.nodes } : undefined,
    retry: false,
  });
  const runId = run.data?.id;
  const [delegation, setDelegation] = useState<ID | null>(null);
  useEffect(() => {
    if (!delegation) return;
    const timer = setTimeout(() => setDelegation(null), 850);
    return () => clearTimeout(timer);
  }, [delegation]);
  const log = useQuery({
    queryKey: keys.log(runId ?? ""),
    // Unlike global node events, log events are subscribed to only while the task is open.
    staleTime: 0,
    queryFn: async () => {
      const loaded = await (shared ? shared.log() : api.runLog(runId!));
      // Lines that arrived live while this was loading are newer than the answer: keep them.
      const live = qc.getQueryData<RunLogEntry[]>(keys.log(runId!)) ?? [];
      return mergeLog(loaded, live);
    },
    enabled: !!runId,
    retry: false,
  });

  // The stream carries every event the page is subscribed to, so each one is checked against this task.
  useLive([`task:${taskId}`], (e) => {
    // Signed-in caches are kept current even off-page by useShellLive.
    if (shared && e.type === "run.updated" && e.data.task_id === taskId) {
      qc.setQueryData<Run | null>(keys.taskRun(taskId), (current) => latestAttempt(current ?? null, e.data));
    }
    if (shared && e.type === "task.updated" && e.data.id === taskId) applyTask(e.data);
    if (e.type === "agent_node.upserted" && e.data.task_id === taskId) {
      const node = e.data;
      const before = tree.data?.nodes;
      if (node.parent_id && before?.some((n) => n.id === node.parent_id) && !before.some((n) => n.id === node.id)
        && (node.status === "running" || node.status === "pending")) setDelegation(node.id);
      if (shared) applyNode(qc, node);
    }
    if (e.type === "run.log") {
      const rid = e.data.run_id ?? runId;
      if (!rid || rid !== runId) return;
      qc.setQueryData<RunLogEntry[]>(keys.log(rid), (l = []) => mergeLog(l, [e.data]));
    }
  });

  return { run, tree, log, delegation };
}

function mergeLog(base: RunLogEntry[], more: RunLogEntry[]): RunLogEntry[] {
  const seen = new Set(base.map((x) => x.seq));
  const extra = more.filter((x) => !seen.has(x.seq));
  return extra.length === 0 ? base : [...base, ...extra].sort((a, b) => a.seq - b.seq);
}
