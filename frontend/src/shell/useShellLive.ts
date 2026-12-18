import { useQueryClient } from "@tanstack/react-query";
import { isActiveRun, keys, useApplyTask } from "@/api/hooks";
import type { Decision, Run, Task, User } from "@/api/types";
import { useHomeLive } from "@/features/home/data";
import { latestAttempt } from "@/lib/run-status";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";
import { useCurrentProject, useSession } from "@/session";

/**
 * The live data every screen relies on, kept current in one place for as long as the shell is mounted:
 * my inbox, active runs, my tasks, and the people list. Pages read these caches (useInbox, useActiveRuns,
 * useUsers) and must not subscribe to the same events again.
 */
export function useShellLive(me: User) {
  const qc = useQueryClient();
  const { setMe } = useSession();
  const { project } = useCurrentProject();
  const applyTask = useApplyTask();
  useHomeLive(me.id, project?.id);

  useLive([`user:${me.id}`, "global"], (e) => {
    if (e.type === "decision.requested" && e.data.user_id === me.id && e.data.status === "pending") {
      qc.setQueryData<Decision[]>(keys.inbox(me.id), (l = []) => [e.data, ...l.filter((d) => d.id !== e.data.id)]);
    }
    if (e.type === "decision.answered" && e.data.user_id === me.id) {
      qc.setQueryData<Decision[]>(keys.inbox(me.id), (l = []) => l.filter((d) => d.id !== e.data.id));
    }
    if (e.type === "run.updated") {
      const apply = (l: Run[] = []) => {
        const rest = l.filter((r) => r.id !== e.data.id);
        return isActiveRun(e.data) ? [e.data, ...rest] : rest;
      };
      qc.setQueryData<Run[]>(keys.projectRuns, (l) => (l ? apply(l) : l));
      if (e.data.user_id === me.id) qc.setQueryData<Run[]>(keys.runs(me.id), (l) => (l ? apply(l) : l));
      // The task's current attempt and the history rows are separate caches. An update to
      // an older preview must never replace a newer run (or its controls).
      const run = e.data;
      if (run.status === "stopped") {
        // The runner expires unanswered questions without emitting decision.answered.
        qc.setQueryData<Decision[]>(keys.inbox(me.id), (list) => list?.filter((d) => d.kind !== "agent_blocked" || d.context.run_id !== run.id));
      }
      qc.setQueryData<Run | null>(keys.taskRun(run.task_id), (current) =>
        current === undefined ? current : latestAttempt(current, run),
      );
      qc.setQueryData<Run>(keys.run(run.id), (current) => current && run);
      const projectId = run.project_id ?? qc.getQueryData<Task>(keys.task(run.task_id))?.project_id ?? project?.id;
      if (projectId) qc.setQueryData<Run[]>(keys.history(projectId), (list) => list && [run, ...list.filter((r) => r.id !== run.id)]);
    }
    if (e.type === "agent_node.upserted") applyNode(qc, e.data);
    if (e.type === "task.created" || e.type === "task.updated" || e.type === "task.deleted") {
      const task = e.data;
      const inbox = keys.inbox(me.id);
      if (task.offered_to_id !== me.id && qc.getQueryData<Decision[]>(inbox)?.some((d) => d.kind === "task_offer" && d.context.task_id === task.id)) {
        void qc.invalidateQueries({ queryKey: inbox });
      }
      // A late echo must not undo a newer drop, even while Board is unmounted.
      const current = qc.getQueryData<Task[]>(keys.tasks(task.project_id))?.find((t) => t.id === task.id);
      const moving = qc.isMutating({
        mutationKey: keys.moveTask(task.project_id),
        predicate: (m) => (m.state.variables as { id: string })?.id === task.id,
      });
      if (e.type !== "task.deleted" && (moving || (current && current.updated_at > task.updated_at))) return;
      applyTask(task, e.type === "task.deleted");
      const mine = e.type !== "task.deleted" && (e.data.assignee_id === me.id || e.data.offered_to_id === me.id);
      qc.setQueryData<Task[]>(keys.userTasks(me.id), (l) => {
        if (!l) return l;
        const rest = l.filter((t) => t.id !== e.data.id);
        return mine ? [...rest, e.data] : rest;
      });
    }
    if (e.type === "meeting.updated") {
      void qc.invalidateQueries({ queryKey: ["meetings"], type: "inactive" });
      if (e.data.status === "scheduled") {
        void qc.invalidateQueries({ queryKey: ["calendar", me.id] });
        void qc.invalidateQueries({ queryKey: ["availability"], type: "inactive" });
      }
    }
    if (e.type === "channel.updated" || e.type === "channel.message") {
      const id = e.type === "channel.updated" ? e.data.id : e.data.channel_id;
      void qc.invalidateQueries({ queryKey: keys.channel(id), type: "inactive" });
      void qc.invalidateQueries({ queryKey: keys.channels(me.id), type: "inactive" });
    }
    if (e.type === "user.updated" || e.type === "user.created") {
      qc.setQueryData<User[]>(keys.users, (l) => {
        if (!l) return l;
        return l.some((u) => u.id === e.data.id) ? l.map((u) => (u.id === e.data.id ? e.data : u)) : [...l, e.data];
      });
      if (e.data.id === me.id) setMe(e.data);
    }
  });
}
