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
export function RunChip({ run, askedName }: { run: Run; askedName?: string }) {
  const active = isActiveRun(run);
  useTick(run.created_at, active);
  const time = active ? formatDuration(run.created_at) : run.status === "done" && run.finished_at ? formatDuration(run.created_at, run.finished_at) : null;
  const label =
    run.status === "waiting"
      ? askedName
        ? `Waiting on ${askedName}`
        : askedName === ""
          ? "Waiting for an answer"
          : "Needs you"
      : { starting: "Starting", running: "Running", paused: "Paused", done: "Done", failed: "Failed", stopped: "Stopped" }[run.status];
  return <StatusBadge status={run.status} label={time ? `${label} · ${time}` : label} className="tabular-nums" />;
}

interface TaskHeaderProps {
  task: Task;
  run: Run | null;
  people: Map<ID, Person>;
  /** Who the run is waiting on, when that is not the viewer: a first name, or "" for "someone on the team". */
  askedName?: string;
  /** Run controls, right-aligned. */
  children?: ReactNode;
}

/** Title, where the task stands, who owns it, and the run chip; the run's controls on the right. */
export function TaskHeader({ task, run, people, askedName, children }: TaskHeaderProps) {
  const assignee = task.assignee_id ? people.get(task.assignee_id) : null;
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-4 border-b px-6 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <h1 className="type-page truncate">{task.title}</h1>
        <div className="flex shrink-0 items-center gap-2">
          <span className="type-meta rounded-md bg-muted px-1.5 py-0.5 text-foreground-secondary">{TASK_STATUS[task.status] ?? task.status}</span>
          {run && <RunChip run={run} askedName={askedName} />}
          <span className="ml-1 flex items-center gap-1.5 text-13 text-foreground-secondary">
            <UserAvatar user={assignee} size={20} />
            {assignee ? assignee.name : <span className="text-muted-foreground">Unassigned</span>}
          </span>
        </div>
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}

/** Deploy, Pause or Resume, Stop, Share. What is offered follows the run's state. */
export function RunControls({ task, run }: { task: Task; run: Run | null }) {
  const qc = useQueryClient();
  const setRun = (next: Run) => qc.setQueryData(keys.taskRun(task.id), next);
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
          {run.status === "paused" ? "Resume" : "Pause"}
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
            Stop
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
        disabled={share.isPending}
        onClick={() => {
          setShareOpen(true);
          if (!share.data) share.mutate();
        }}
      >
        <Share2 strokeWidth={1.5} />
        Share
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
