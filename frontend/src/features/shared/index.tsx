import { useQuery } from "@tanstack/react-query";
import { Link2Off } from "lucide-react";
import { useParams } from "react-router-dom";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import type { SharedView } from "@/api/types";
import { EmptyState } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";
import { ExecutionBody, TaskHeader, useTaskLive } from "@/features/task";
import { LegacyPage } from "@/legacy/LegacyPage";
import { LiveProvider, useLiveStatus } from "@/live/useLive";
import { cn } from "@/lib/utils";

/**
 * Read-only, no login: what a client sees from a shared link. It talks to /api/shared/{token} and nothing else
 * (the view, its own event stream, the run log), because every other endpoint needs a signed-in user.
 */
export function SharedTaskPage() {
  const { token = "" } = useParams();
  const shared = useQuery({ queryKey: ["shared", token], queryFn: () => api.shared(token), retry: false });
  return (
    <LiveProvider url={api.sharedEventsUrl(token)}>
      <div className="flex h-svh flex-col">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
          <span className="text-sm font-medium">Virtual Workspace</span>
          <span className="text-13 text-muted-foreground">Read-only view shared by the team</span>
          <LivePill />
        </header>
        <main className="min-h-0 flex-1 overflow-auto">
          {shared.data ? (
            // Ported from the old UI as is; phase two rebuilds this screen on the design system.
            <LegacyPage>
              <SharedBody token={token} view={shared.data} />
            </LegacyPage>
          ) : shared.isLoading ? (
            <div className="flex flex-col gap-3 p-6" aria-busy>
              <Skeleton className="h-7 w-80" />
              <Skeleton className="h-96 w-full" />
            </div>
          ) : (
            <EmptyState icon={Link2Off} title="This link does not work any more" description="Ask the team for a new one." />
          )}
        </main>
      </div>
    </LiveProvider>
  );
}

function SharedBody({ token, view }: { token: string; view: SharedView }) {
  const people = new Map((view.people ?? []).map((p) => [p.id, p]));
  const { run, tree, log } = useTaskLive(
    view.task.id,
    { run: view.run, nodes: view.nodes },
    { view: () => api.shared(token), log: () => api.sharedLog(token) },
  );
  // Live `task.updated` events land in the task cache (useTaskLive), so read the task from there.
  const task =
    useQuery({
      queryKey: keys.task(view.task.id),
      queryFn: () => api.shared(token).then((v) => v.task),
      initialData: view.task,
    }).data ?? view.task;
  return (
    <div className="task-page">
      <TaskHeader task={task} users={people} readOnly />
      <ExecutionBody
        task={task}
        run={run.data ?? null}
        nodes={tree.data?.nodes ?? []}
        treeError={null}
        treeLoading={false}
        log={log.data ?? []}
        readOnly
      />
    </div>
  );
}

function LivePill() {
  const live = useLiveStatus();
  return (
    <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <span className={cn("size-2 rounded-full", live === "live" ? "bg-status-done" : "bg-status-pending")} aria-hidden />
      {live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Offline"}
    </span>
  );
}
