import { useQueryClient } from "@tanstack/react-query";
import { isActiveRun, keys } from "@/api/hooks";
import type { Decision, Run, Task, User } from "@/api/types";
import { useLive } from "@/live/useLive";
import { useSession } from "@/session";

/**
 * The live data every screen relies on, kept current in one place for as long as the shell is mounted:
 * my inbox, active runs, my tasks, and the people list. Pages read these caches (useInbox, useActiveRuns,
 * useUsers) and must not subscribe to the same events again.
 */
export function useShellLive(me: User) {
  const qc = useQueryClient();
  const { setMe } = useSession();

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
    }
    if (e.type === "task.created" || e.type === "task.updated" || e.type === "task.deleted") {
      const mine = e.type !== "task.deleted" && (e.data.assignee_id === me.id || e.data.offered_to_id === me.id);
      qc.setQueryData<Task[]>(keys.userTasks(me.id), (l) => {
        if (!l) return l;
        const rest = l.filter((t) => t.id !== e.data.id);
        return mine ? [...rest, e.data] : rest;
      });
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
