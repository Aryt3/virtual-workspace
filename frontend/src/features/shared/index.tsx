import { Logo } from "@/components/app/logo";
import { useQuery } from "@tanstack/react-query";
import { Eye, Link2Off } from "lucide-react";
import { useParams } from "react-router-dom";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import type { SharedView } from "@/api/types";
import { EmptyState } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";
import { ExecutionView, TaskHeader, useTaskLive } from "@/features/task";
import { LiveProvider, useLiveStatus } from "@/live/useLive";
import { finishingStep } from "@/lib/run-status";
import { cn } from "@/lib/utils";

/**
 * Read-only, no login: what a client sees from a shared link. The same split view as the team's, without
 * the sidebar and without controls. It talks to /api/shared/{token} and nothing else (the view, its own
 * event stream, the run log), because every other endpoint needs a signed-in user.
 */
export function SharedTaskPage() {
  const { token = "" } = useParams();
  const shared = useQuery({ queryKey: ["shared", token], queryFn: () => api.shared(token), retry: false });
  // The event stream opens once the link has proved good: a dead link has nothing to connect to, and its "Connecting" would never end.
  const alive = !!shared.data;
  const frame = (
    <div className="flex h-svh flex-col">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b bg-subtle px-3 sm:px-6">
        <Logo className="size-5" />
        <span className="type-title truncate">Virtual Workspace</span>
        <span className="type-meta inline-flex h-5 items-center gap-1 rounded-md border bg-background px-1.5 text-foreground-secondary">
          <Eye className="size-3" strokeWidth={2} aria-hidden />
          View only
        </span>
        {alive && <LivePill />}
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        {shared.data ? (
          <SharedBody token={token} view={shared.data} />
        ) : shared.isLoading ? (
          <div className="flex flex-1 flex-col" aria-busy>
            <div className="flex h-14 items-center border-b px-6">
              <Skeleton className="h-6 w-80" />
            </div>
            <div className="flex-1 bg-subtle" />
          </div>
        ) : (
          <EmptyState icon={Link2Off} title="This link is no longer active" description="Ask the team for a new one." />
        )}
      </main>
    </div>
  );
  return alive ? <LiveProvider url={api.sharedEventsUrl(token)}>{frame}</LiveProvider> : frame;
}

function SharedBody({ token, view }: { token: string; view: SharedView }) {
  const people = new Map((view.people ?? []).map((p) => [p.id, p]));
  const { run, tree, log, delegation } = useTaskLive(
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
    <>
      <TaskHeader task={task} run={run.data ?? null} people={people} settling={finishingStep(run.data, tree.data?.nodes ?? [])} />
      <ExecutionView key={run.data?.id ?? task.id} task={task} run={run.data ?? null} nodes={tree.data?.nodes ?? []} log={log.data ?? []} people={people} readOnly delegation={delegation} logLoading={log.isLoading} logError={log.isError} treeError={tree.isError} />
    </>
  );
}

function LivePill() {
  const live = useLiveStatus();
  return (
    <span className="type-meta ml-auto inline-flex items-center gap-1.5 text-muted-foreground">
      <span className={cn("size-2 rounded-full", live === "live" ? "bg-status-done" : "bg-status-pending")} aria-hidden />
      {live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Offline"}
    </span>
  );
}
