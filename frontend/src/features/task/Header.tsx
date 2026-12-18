import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Pause, Play, Power, Rocket, Share2, Square } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { isActiveRun, keys } from "@/api/hooks";
import type { ID, Run, Task } from "@/api/types";
import { formatDuration, StatusBadge, UserAvatar } from "@/components/app";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { latestAttempt } from "@/lib/run-status";
import { mockEnabled } from "@/mock";
import { hasContainer } from "./Inspector";

type Person = { id: ID; name: string };

const TASK_STATUS: Record<string, string> = { backlog: "Backlog", todo: "To do", in_progress: "In progress", review: "Review", done: "Done" };

/** Re-render on a timer, for the run chip's clock: every second in the first minute, then every ten. */
function useTick(since: string | undefined, active: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active || !since) return;
    const young = Date.now() - Date.parse(since) < 60_000;
    const t = setInterval(() => tick((n) => n + 1), young ? 1000 : 10_000);
    return () => clearInterval(t);
  });
}

/** "Running · 12m": the run's status and how long it has been going, or took. */
export function RunChip({ run, waiting, settling }: { run: Run; waiting?: string; settling?: boolean }) {
  const active = isActiveRun(run);
  useTick(run.created_at, active);
  // A parent awaiting its children can remain running until Resume. Bound the transition
  // copy; the node badges themselves always follow the stream, never a timer.
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    setRequested(false);
    if (!settling) return;
    const timer = setTimeout(() => setRequested(true), 8000);
    return () => clearTimeout(timer);
  }, [run.id, settling]);
  const time = active ? formatDuration(run.created_at) : run.finished_at ? formatDuration(run.created_at, run.finished_at) : null;
  if (settling) return <StatusBadge status="paused" label={requested ? "Pause requested" : "Pausing · finishing current step"} className="bg-muted text-foreground-secondary" />;
  const status = waiting && run.status !== "paused" ? "waiting" : run.status;
  const label = status === "waiting" ? waiting ?? "Needs input" : status[0].toUpperCase() + status.slice(1);
  return <StatusBadge status={status} label={time ? `${label} · ${time}` : label} className="max-w-full overflow-hidden tabular-nums" />;
}

interface TaskHeaderProps {
  task: Task;
  run: Run | null;
  people: Map<ID, Person>;
  waiting?: string;
  settling?: boolean;
  historical?: boolean;
  /** Run controls, right-aligned. */
  children?: ReactNode;
}

/** Title, where the task stands, who owns it, and the run chip; the run's controls on the right. */
export function TaskHeader({ task, run, people, waiting, settling, historical, children }: TaskHeaderProps) {
  const assignee = task.assignee_id ? people.get(task.assignee_id) : null;
  return (
    <header className="@container shrink-0 border-b">
      <div className="flex items-center gap-2 px-3 py-2 @min-[52rem]:gap-4 @min-[52rem]:px-5 @min-[52rem]:py-3 @max-[40rem]:flex-wrap">
        <div className="flex min-w-0 flex-1 items-center gap-3 @max-[40rem]:contents @max-[64rem]:flex-wrap @max-[64rem]:gap-y-1">
          <h1 className="type-page min-w-0 truncate @max-[64rem]:basis-full @max-[64rem]:text-base @max-[40rem]:line-clamp-2 @max-[40rem]:wrap-anywhere @max-[40rem]:whitespace-normal" title={task.title}>{task.title}</h1>
          <div className="flex min-w-0 max-w-full shrink-0 items-center gap-2 @max-[40rem]:mr-auto" aria-live="polite">
            {run && <RunChip run={run} waiting={waiting} settling={settling} />}
            {historical ? (
              <span className="type-meta text-muted-foreground">Run history · View only</span>
            ) : (
              <>
                <span className="type-small text-foreground-secondary @max-[74rem]:hidden">{TASK_STATUS[task.status] ?? task.status}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-13 text-foreground-secondary @max-[26rem]:hidden">
                  <UserAvatar user={assignee} size={20} />
                  <span className="max-w-32 truncate @max-[74rem]:hidden">{assignee?.name ?? "Unassigned"}</span>
                </span>
              </>
            )}
          </div>
        </div>
        {children && <div className="flex shrink-0 items-center gap-1.5 @max-[40rem]:max-w-full @max-[40rem]:flex-wrap @max-[40rem]:[&>button]:px-2 @max-[26rem]:[&>button]:gap-1 @max-[26rem]:[&>button]:px-1.5">{children}</div>}
      </div>
    </header>
  );
}

/** Deploy, Pause or Resume, Stop, Share. What is offered follows the run's state. */
export function RunControls({ task, run }: { task: Task; run: Run | null }) {
  const qc = useQueryClient();
  const setRun = (next: Run) => qc.setQueryData<Run | null>(keys.taskRun(task.id), (current) =>
    latestAttempt(current ?? null, next),
  );
  const fail = (title: string) => (e: unknown) => toast.error(title, { description: (e as Error).message });

  const deploy = useMutation({
    mutationFn: () => api.deploy(task.id),
    onSuccess: (next) => {
      setRun(next);
      void qc.invalidateQueries({ queryKey: keys.tree(task.id) });
    },
    onError: fail("Could not deploy agents"),
  });
  const action = useMutation({
    mutationFn: (a: "pause" | "resume" | "stop") => api.runAction(run!.id, a),
    onSuccess: setRun,
    onError: fail("That did not work"),
  });
  const [shareOpen, setShareOpen] = useState(false);
  const share = useMutation({ mutationFn: () => api.share(task.id), onError: fail("Could not create a share link") });

  const active = !!run && isActiveRun(run);
  const lingering = !!run && run.status === "done" && hasContainer(run);

  return (
    <>
      {/* A demo run has no agent loop to hold or wake. */}
      {active && run.status !== "starting" && !run.demo && (
        <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate(run.status === "paused" ? "resume" : "pause")}>
          {run.status === "paused" ? <Play strokeWidth={1.5} /> : <Pause strokeWidth={1.5} />}
          {action.isPending && action.variables !== "stop"
            ? action.variables === "resume" ? "Resuming…" : "Pausing…"
            : run.status === "paused" ? "Resume" : "Pause"}
        </Button>
      )}
      {active && (
        <Confirm
          title="Stop this run?"
          description={
            run.demo
              ? "This is a sample run from the demo data. Stopping it frees the task so you can deploy real agents."
              : "Every agent stops where it is and the container is removed, together with the preview and any work that was not pushed."
          }
          confirm="Stop run"
          destructive
          onConfirm={() => action.mutate("stop")}
        >
          <Button variant="outline" disabled={action.isPending}>
            <Square strokeWidth={1.5} />
            {action.isPending && action.variables === "stop" ? "Stopping…" : "Stop"}
          </Button>
        </Confirm>
      )}
      {lingering && (
        <Confirm
          title="Shut down the preview?"
          description="The run is finished, but its container is still up so the preview keeps working. Shutting it down removes both; the lead can no longer be messaged."
          confirm="Shut down"
          onConfirm={() => action.mutate("stop")}
        >
          <Button variant="outline" disabled={action.isPending}>
            <Power strokeWidth={1.5} />
            Shut down preview
          </Button>
        </Confirm>
      )}
      <Button
        variant="outline"
        aria-label="Share"
        disabled={share.isPending}
        onClick={() => {
          setShareOpen(true);
          if (!share.data) share.mutate();
        }}
      >
        <Share2 strokeWidth={1.5} />
        <span className="@max-[30rem]:sr-only">Share</span>
      </Button>
      {!active && (
        <Button disabled={deploy.isPending} onClick={() => deploy.mutate()}>
          <Rocket strokeWidth={1.5} />
          {deploy.isPending ? "Deploying" : run ? "Deploy again" : "Deploy"}
        </Button>
      )}
      <ShareDialog open={shareOpen} onOpenChange={setShareOpen} token={share.data?.token} failed={share.isError} />
    </>
  );
}

/** The primary action of the empty canvas. */
export function DeployButton({ task }: { task: Task }) {
  const qc = useQueryClient();
  const deploy = useMutation({
    mutationFn: () => api.deploy(task.id),
    onSuccess: (next) => {
      qc.setQueryData(keys.taskRun(task.id), next);
      void qc.invalidateQueries({ queryKey: keys.tree(task.id) });
    },
    onError: (e) => toast.error("Could not deploy agents", { description: (e as Error).message }),
  });
  return (
    <Button disabled={deploy.isPending} onClick={() => deploy.mutate()}>
      <Rocket strokeWidth={1.5} />
      {deploy.isPending ? "Deploying" : "Deploy"}
    </Button>
  );
}

function Confirm(props: { title: string; description: string; confirm: string; destructive?: boolean; onConfirm(): void; children: ReactNode }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{props.children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={props.destructive ? "destructive" : "default"} onClick={props.onConfirm}>
            {props.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ShareDialog({ open, onOpenChange, token, failed }: { open: boolean; onOpenChange(open: boolean): void; token?: string; failed: boolean }) {
  const url = token ? `${window.location.origin}/shared/${token}${mockEnabled() ? "?mock=1" : ""}` : "";
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(url)
      .then(() => setCopied(true))
      .catch(() => toast.error("Could not copy the link", { description: "Select it and copy it by hand." }));
  };
  return (
    <Dialog open={open && !failed} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share this task</DialogTitle>
          <DialogDescription>Anyone with the link can watch the agents work, live and read-only. No sign-in needed.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input readOnly value={url} placeholder="Creating the link" aria-label="Share link" onFocus={(e) => e.target.select()} className="min-w-0 flex-1 font-mono text-13" />
          <Button onClick={copy} disabled={!token} className="w-24">
            {copied ? <Check strokeWidth={1.5} /> : <Copy strokeWidth={1.5} />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <DialogFooter className="sm:justify-start">
          <Button variant="link" className="h-auto p-0 text-brand has-[>svg]:px-0" asChild>
            <a href={url || undefined} target="_blank" rel="noreferrer" aria-disabled={!token}>
              Open the shared view
              <ExternalLink strokeWidth={1.5} />
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
