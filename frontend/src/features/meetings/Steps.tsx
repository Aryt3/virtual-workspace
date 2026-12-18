import { Check, CircleAlert, X } from "lucide-react";
import { Fragment } from "react";
import type { Meeting } from "@/api/types";
import { cn } from "@/lib/utils";
import { failedAt } from "./model";

const STEPS = [
  { key: "collecting", label: "Collecting" },
  { key: "confirming", label: "Confirming" },
  { key: "scheduled", label: "Scheduled" },
] as const;

type State = "done" | "current" | "waiting" | "upcoming" | "failed";

/** Collecting → Confirming → Scheduled. `needsMe` turns the current step amber: it is waiting on the reader. */
export function Steps({ meeting, needsMe = false }: { meeting: Meeting; needsMe?: boolean }) {
  const failed = meeting.status === "failed";
  const at = STEPS.findIndex((s) => s.key === (failed ? failedAt(meeting) : meeting.status));
  const state = (i: number): State => {
    if (meeting.status === "scheduled" || i < at) return "done";
    if (i > at) return "upcoming";
    return failed ? "failed" : needsMe ? "waiting" : "current";
  };
  return (
    <ol className="flex items-center gap-2" aria-label="Progress">
      {STEPS.map((s, i) => {
        const st = state(i);
        return (
          <Fragment key={s.key}>
            {i > 0 && <li aria-hidden className={cn("h-px w-6", state(i) === "upcoming" ? "bg-border" : "bg-border-strong")} />}
            <li aria-current={st === "current" || st === "waiting" ? "step" : undefined} className="flex items-center gap-1.5">
              <StepMark state={st} />
              <span className={cn("text-13", st === "upcoming" ? "text-muted-foreground" : "font-medium", st === "done" && "text-foreground-secondary", st === "failed" && "text-status-failed", st === "waiting" && "text-status-attention-text")}>
                {st === "failed" ? `Stopped while ${s.label.toLowerCase()}` : s.label}
              </span>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

function StepMark({ state }: { state: State }) {
  const base = "flex size-4 shrink-0 items-center justify-center rounded-full";
  if (state === "done")
    return (
      <span className={cn(base, "bg-status-done-subtle text-status-done")}>
        <Check className="size-3" strokeWidth={2.5} aria-label="Done" />
      </span>
    );
  if (state === "failed")
    return (
      <span className={cn(base, "bg-status-failed-subtle text-status-failed")}>
        <X className="size-3" strokeWidth={2.5} aria-label="Stopped" />
      </span>
    );
  if (state === "waiting") return <CircleAlert className="size-4 shrink-0 text-status-attention" strokeWidth={2} aria-label="Waiting for you" />;
  if (state === "current")
    return (
      <span className={base}>
        <span className="size-2 animate-status-pulse rounded-full bg-status-running text-status-running" />
      </span>
    );
  return <span className={cn(base, "border-[1.5px] border-border-strong")} />;
}
