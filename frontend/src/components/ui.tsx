import type { ReactNode } from "react";
import { isMissing } from "../api/client";
import type { User } from "../api/types";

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

const STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  running: "Running",
  waiting: "Needs input",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  starting: "Starting",
  paused: "Paused",
  collecting: "Collecting slots",
  confirming: "Confirming",
  scheduled: "Scheduled",
  open: "Open",
  resolved: "Resolved",
};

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
  return (
    <span className={`status st-${status}`}>
      <StatusIcon status={status} />
      <span>{label ?? STATUS_LABEL[status] ?? status}</span>
    </span>
  );
}

// ---- agent source -------------------------------------------------------------

const SOURCE_LABEL: Record<string, string> = {
  platform: "Workbench",
  docker: "Docker",
  pa: "PA",
  dots: "Dots",
  grok: "Grok",
  external: "External",
};

/** Where an agent comes from. Each source has its own glyph shape as well as colour. */
export function SourceBadge({ source }: { source: string }) {
  const known = source in SOURCE_LABEL ? source : "external";
  return (
    <span className={`source src-${known}`} title={`Agent from ${SOURCE_LABEL[known] ?? source}`}>
      <SourceGlyph source={known} />
      {SOURCE_LABEL[source] ?? source}
    </span>
  );
}

function SourceGlyph({ source }: { source: string }) {
  const p = { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": true } as const;
  switch (source) {
    case "docker":
      return <svg {...p}><rect x="1" y="1" width="8" height="8" rx="1" fill="currentColor" /></svg>;
    case "pa":
      return <svg {...p}><circle cx="5" cy="5" r="4" fill="currentColor" /></svg>;
    case "dots":
      return (
        <svg {...p}>
          <circle cx="2.5" cy="2.5" r="1.6" fill="currentColor" />
          <circle cx="7.5" cy="2.5" r="1.6" fill="currentColor" />
          <circle cx="2.5" cy="7.5" r="1.6" fill="currentColor" />
          <circle cx="7.5" cy="7.5" r="1.6" fill="currentColor" />
        </svg>
      );
    case "grok":
      return <svg {...p}><path d="M5 0.5L9.5 5 5 9.5 0.5 5z" fill="currentColor" /></svg>;
    case "platform":
      return <svg {...p}><path d="M5 0.8l4.2 8.4H0.8z" fill="currentColor" /></svg>;
    default:
      return <svg {...p}><path d="M5 1L9 5 5 9 1 5z" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;
  }
}

// ---- people ------------------------------------------------------------------

const HUES = [212, 168, 28, 280, 340, 96, 192, 252];
export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}
function hue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

export function Avatar({ user, size = 22, pa = false }: { user: Pick<User, "id" | "name"> | null | undefined; size?: number; pa?: boolean }) {
  if (!user) return <span className="avatar avatar-empty" style={{ width: size, height: size }} aria-hidden />;
  return (
    <span
      className={`avatar${pa ? " avatar-pa" : ""}`}
      style={{ width: size, height: size, fontSize: size * 0.42, ["--h" as string]: hue(user.id) }}
      title={pa ? `${user.name}'s PA` : user.name}
      aria-hidden
    >
      {initials(user.name)}
    </span>
  );
}

export function firstName(u: Pick<User, "name"> | null | undefined) {
  return u?.name.split(" ")[0] ?? "Someone";
}

// ---- empty / missing states -----------------------------------------------------

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children && <p className="empty-body">{children}</p>}
      {action}
    </div>
  );
}

/** Shown when a module's endpoints 404 on this backend. */
export function QueryState({
  error,
  module,
  what,
  loading,
}: {
  error: unknown;
  module: string;
  what: string;
  loading?: boolean;
}) {
  if (loading) return <div className="loading">Loading {what}…</div>;
  if (!error) return null;
  if (isMissing(error))
    return (
      <Empty title={`${what[0].toUpperCase() + what.slice(1)} aren't available yet`}>
        This backend doesn't run the <b>{module}</b> module. Start it, or open the app with <code>?mock=1</code> to
        explore with sample data.
      </Empty>
    );
  return <Empty title={`Couldn't load ${what}`}>{error instanceof Error ? error.message : String(error)}</Empty>;
}

// ---- time ----------------------------------------------------------------------

export function timeAgo(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function clock(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function slot(start: string | null, end: string | null) {
  if (!start) return "No slot yet";
  const s = new Date(start);
  const day = s.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${clock(start)}${end ? ` to ${clock(end)}` : ""}`;
}

export const EXPERTISE_LABEL = (tag: string) => tag.replace(/_/g, " ");

/** Scroll the nearest scroll box around `el` to its end, and nothing further out: scrollIntoView would also
 *  move the page itself and hide the header, and so would climbing past a list that does not overflow yet. */
export function scrollToEnd(el: HTMLElement | null) {
  for (let box = el?.parentElement; box && box !== document.body; box = box.parentElement) {
    const oy = getComputedStyle(box).overflowY;
    if (oy === "auto" || oy === "scroll") {
      box.scrollTop = box.scrollHeight;
      return;
    }
  }
}
