import { Check, CircleAlert, CircleDashed, Pause, Square, X, type LucideIcon } from "lucide-react";
import type { AgentNode } from "@/api/types";
import { cn } from "@/lib/utils";

/*
 * One vocabulary for every status in the product (agent nodes, runs, meetings, rooms).
 * Six tones, each with its own shape as well as its colour, so status never rests on colour alone.
 * Amber ("attention") means exactly one thing: waiting on a person.
 */

export type StatusTone = "running" | "attention" | "done" | "failed" | "pending" | "paused";

interface StatusInfo {
  tone: StatusTone;
  label: string;
  icon?: LucideIcon; // none = a plain dot
}

const STATUS: Record<string, StatusInfo> = {
  // agent nodes and runs
  pending: { tone: "pending", label: "Pending", icon: CircleDashed },
  starting: { tone: "running", label: "Starting" },
  running: { tone: "running", label: "Running" },
  waiting: { tone: "attention", label: "Needs input", icon: CircleAlert },
  paused: { tone: "paused", label: "Paused", icon: Pause },
  done: { tone: "done", label: "Done", icon: Check },
  failed: { tone: "failed", label: "Failed", icon: X },
  stopped: { tone: "paused", label: "Stopped", icon: Square },
  // meetings
  collecting: { tone: "running", label: "Collecting" },
  confirming: { tone: "attention", label: "Confirming", icon: CircleAlert },
  scheduled: { tone: "done", label: "Scheduled", icon: Check },
  // rooms
  open: { tone: "running", label: "Open" },
  resolved: { tone: "done", label: "Resolved", icon: Check },
};

export function statusInfo(status: string): StatusInfo {
  return STATUS[status] ?? { tone: "pending", label: status.replace(/_/g, " "), icon: CircleDashed };
}

/** Nodes have no "paused" status: a paused agent is `waiting` with activity "Paused". */
export function nodeStatus(n: Pick<AgentNode, "status" | "meta">): string {
  return n.status === "waiting" && n.meta?.activity === "Paused" ? "paused" : n.status;
}

const TONE_TEXT: Record<StatusTone, string> = {
  running: "text-status-running",
  attention: "text-status-attention",
  done: "text-status-done",
  failed: "text-status-failed",
  pending: "text-status-pending",
  paused: "text-status-paused",
};

const TONE_BADGE: Record<StatusTone, string> = {
  running: "border-transparent bg-status-running-subtle text-status-running",
  attention: "border-status-attention-border bg-status-attention-subtle text-status-attention-text",
  done: "border-transparent bg-status-done-subtle text-status-done",
  failed: "border-status-failed-border bg-status-failed-subtle text-status-failed",
  pending: "border-dashed border-border-strong text-muted-foreground",
  paused: "border-transparent text-status-paused",
};

interface StatusProps {
  status: string;
  /** Override the default label ("Needs you", "Running", ...). */
  label?: string;
  className?: string;
}

/**
 * The small status mark: a dot for running (with a soft pulse), an icon for everything else.
 * Use it where space is tight (tree nodes, board cards, sidebar rows) and the label is clear from context.
 */
export function StatusDot({ status, label, className, pulse = true }: StatusProps & { pulse?: boolean }) {
  const info = statusInfo(status);
  const Icon = info.icon;
  return (
    <span
      data-slot="status-dot"
      data-tone={info.tone}
      role="img"
      aria-label={label ?? info.label}
      title={label ?? info.label}
      className={cn("inline-flex size-3.5 shrink-0 items-center justify-center", TONE_TEXT[info.tone], className)}
    >
      {Icon ? (
        <Icon className="size-3.5" strokeWidth={info.tone === "pending" ? 1.5 : 2.25} aria-hidden />
      ) : (
        <span className={cn("size-2 rounded-full bg-current", pulse && info.tone === "running" && "animate-status-pulse")} />
      )}
    </span>
  );
}

/** Status with its label, as a badge. Use it once per object (header, table cell, list row). */
export function StatusBadge({ status, label, className }: StatusProps) {
  const info = statusInfo(status);
  const Icon = info.icon;
  return (
    <span
      data-slot="status-badge"
      data-tone={info.tone}
      className={cn(
        "type-meta inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 whitespace-nowrap",
        TONE_BADGE[info.tone],
        className,
      )}
    >
      {Icon ? (
        <Icon className="size-3" strokeWidth={2.25} aria-hidden />
      ) : (
        <span className="size-1.5 rounded-full bg-current" aria-hidden />
      )}
      {label ?? info.label}
    </span>
  );
}

/** The amber "Needs you" marker for cards and rows whose agent is asking a person. */
export function NeedsYouBadge({ label = "Needs you", className }: { label?: string; className?: string }) {
  return <StatusBadge status="waiting" label={label} className={className} />;
}
