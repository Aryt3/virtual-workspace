/*
 * TRANSITIONAL helpers for the pages ported from the old UI. Everything here forwards to the shared building
 * blocks in "@/components/app", so ported pages already look like the new system. New code must import from
 * "@/components/app" directly; delete this file with the rest of src/legacy when no feature imports it.
 */
import { CircleSlash, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { isMissing } from "@/api/client";
import type { User } from "@/api/types";
import { EmptyState, formatAgo, formatDate, formatTime, SourceIcon, StatusBadge, UserAvatar } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";

export { firstName } from "@/api/hooks";

// ---- status ---------------------------------------------------------------

export type AnyStatus =
  | "pending"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "stopped"
  | "starting"
  | "paused"
  | "collecting"
  | "confirming"
  | "scheduled"
  | "open"
  | "resolved";

/** Glyph per status, so status never relies on colour alone. */
export function StatusIcon({ status, size = 14 }: { status: string; size?: number }) {
  const s = size;
  const common = { width: s, height: s, viewBox: "0 0 16 16", "aria-hidden": true } as const;
  switch (status) {
    case "running":
    case "starting":
    case "collecting":
      return (
        <svg {...common} className="spin">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.5" />
          <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      );
    case "waiting":
    case "confirming":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M6.2 6.1a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4" fill="none" stroke="var(--human-ink-on)" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8" cy="11.8" r=".95" fill="var(--human-ink-on)" />
        </svg>
      );
    case "done":
    case "scheduled":
    case "resolved":
      return (
        <svg {...common}>
          <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "failed":
      return (
        <svg {...common}>
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );
    case "stopped":
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" />
        </svg>
      );
    case "paused":
      return (
        <svg {...common}>
          <rect x="3.5" y="3" width="3" height="10" rx="1" fill="currentColor" />
          <rect x="9.5" y="3" width="3" height="10" rx="1" fill="currentColor" />
        </svg>
      );
    case "open":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="4" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="2.6 2.2" />
        </svg>
      );
  }
}

export function Status({ status, label }: { status: string; label?: string }) {
  return <StatusBadge status={status} label={label} />;
}

export function SourceBadge({ source }: { source: string }) {
  return <SourceIcon source={source} />;
}

export function Avatar({ user, size = 22, pa = false }: { user: Pick<User, "id" | "name"> | null | undefined; size?: number; pa?: boolean }) {
  return <UserAvatar user={user} size={size} pa={pa} />;
}

export function Empty({ title, children, action, icon = CircleSlash }: { title: string; children?: ReactNode; action?: ReactNode; icon?: LucideIcon }) {
  return <EmptyState icon={icon} title={title} description={children} action={action} />;
}

/** Loading and failure for a query. No developer copy: a missing endpoint reads as "nothing here yet". */
export function QueryState({ error, what, loading }: { error: unknown; module?: string; what: string; loading?: boolean }) {
  if (loading)
    return (
      <div className="flex flex-col gap-2 p-1" aria-busy>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-4/5" />
        <Skeleton className="h-9 w-3/5" />
      </div>
    );
  if (!error) return null;
  const What = what[0].toUpperCase() + what.slice(1);
  if (isMissing(error)) return <Empty title={`${What} are not available right now`} />;
  return <Empty title={`Could not load ${what}`}>{error instanceof Error ? error.message : String(error)}</Empty>;
}

export const timeAgo = (iso: string) => formatAgo(iso);
export const clock = (iso: string) => formatTime(iso);

export function slot(start: string | null, end: string | null) {
  if (!start) return "No slot yet";
  return `${formatDate(start)}, ${formatTime(start)}${end ? `–${formatTime(end)}` : ""}`;
}

/** Scroll the nearest scroll box around `el` to its end, and nothing further out. */
export function scrollToEnd(el: HTMLElement | null) {
  for (let box = el?.parentElement; box && box !== document.body; box = box.parentElement) {
    const oy = getComputedStyle(box).overflowY;
    if (oy === "auto" || oy === "scroll") {
      box.scrollTop = box.scrollHeight;
      return;
    }
  }
}
