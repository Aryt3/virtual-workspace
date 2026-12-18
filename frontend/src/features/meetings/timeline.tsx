import { Check, CircleAlert, Info, NotebookPen, Waypoints, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { firstName } from "@/api/hooks";
import type { ID } from "@/api/types";
import { Digits, formatDateTime, formatTime, UserAvatar } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Range, Row } from "./model";

/*
 * The row both views are made of: the brokered transcript and the room chat. No bubbles. A row is a 20px
 * avatar, a name, a time, and a body whose shape depends on what kind of statement it is: free time is a set
 * of chips, a proposal a dashed chip, the booking a green one, a note is muted, the closing summary is a block.
 */

/** The manager has no person behind it, so it gets a mark of its own instead of an avatar. */
export function ManagerMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <span
      role="img"
      aria-label="Manager"
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground", className)}
      style={{ width: size, height: size }}
    >
      <Waypoints style={{ width: size * 0.6, height: size * 0.6 }} strokeWidth={1.75} aria-hidden />
    </span>
  );
}

/** A stretch of time. Dashed means proposed, green means booked, plain means free. */
export function RangeChip({ range, tone = "free" }: { range: Range; tone?: "free" | "proposed" | "booked" }) {
  return (
    <span
      className={cn(
        "inline-flex min-h-6 max-w-full flex-wrap items-center gap-x-1 rounded-md border px-1.5 py-0.5 text-xs",
        tone === "free" && "bg-subtle text-foreground-secondary",
        tone === "proposed" && "border-dashed border-brand/50 bg-brand-subtle text-foreground",
        tone === "booked" && "border-transparent bg-status-done-subtle text-foreground",
      )}
    >
      {tone === "booked" && <Check className="size-3 text-status-done" strokeWidth={2.25} aria-hidden />}
      <span><Digits>{range.label}</Digits></span>
      {range.zone && <span className="text-muted-foreground">{range.zone}</span>}
    </span>
  );
}

const SHOWN = 3;

function FreeRanges({ ranges }: { ranges: Range[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? ranges : ranges.slice(0, SHOWN);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((r, i) => (
        <RangeChip key={i} range={r} />
      ))}
      {ranges.length > SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((a) => !a)}
          className="inline-flex h-6 items-center rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {all ? "Show fewer" : `+${ranges.length - SHOWN} more`}
        </button>
      )}
    </div>
  );
}

function Body({ row }: { row: Row }) {
  const owner = row.speaker.type === "pa" ? firstName(row.speaker.user) : "";
  switch (row.kind) {
    case "availability":
      return (
        <div className="mt-1 grid gap-1">
          {row.ranges && row.ranges.length > 0 ? <FreeRanges ranges={row.ranges} /> : <p className="text-sm text-foreground-secondary">{row.outside ? "No free time inside working hours." : "No free time in that window."}</p>}
          {(!!row.outside || row.tail) && (
            <p className="text-xs text-muted-foreground">
              {[row.outside ? `${row.outside} more outside working hours, if ${owner} agrees.` : "", row.tail].filter(Boolean).join(" ")}
            </p>
          )}
        </div>
      );
    case "proposal":
      return (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          {row.slot ? <RangeChip range={row.slot} tone="proposed" /> : null}
          <p className="min-w-0 text-sm">{row.slot ? row.tail : row.text}</p>
        </div>
      );
    case "confirm":
      return (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          {row.slot ? (
            <RangeChip range={row.slot} tone="booked" />
          ) : (
            <Check className="size-4 text-status-done" strokeWidth={2} aria-label="Booked" />
          )}
          <p className="min-w-0 text-sm">{row.slot ? "Booked on participants’ calendars." : row.text}</p>
        </div>
      );
    case "reply":
      return (
        <p className="flex items-start gap-1.5 text-sm">
          {row.accepted ? (
            <Check className="mt-0.5 size-4 shrink-0 text-status-done" strokeWidth={2} aria-label="Accepted" />
          ) : (
            <X className="mt-0.5 size-4 shrink-0 text-status-failed" strokeWidth={2} aria-label="Declined" />
          )}
          {row.text}
        </p>
      );
    case "summary":
      return (
        <div className="mt-1 rounded-lg border bg-subtle p-3">
          <p className="type-meta flex items-center gap-1.5 text-muted-foreground">
            <NotebookPen className="size-3.5" strokeWidth={1.5} aria-hidden />
            Kept in the project manager’s memory
          </p>
          <p className="mt-1 text-13 whitespace-pre-wrap text-foreground-secondary">{row.text}</p>
        </div>
      );
    case "note":
      return <p className="text-sm text-foreground-secondary">{row.text}</p>;
    default:
      if (row.ranges?.length)
        return (
          <div className="mt-0.5 grid gap-1">
            {row.lead && <p className="text-sm">{row.lead}</p>}
            <FreeRanges ranges={row.ranges} />
            {row.tail && <p className="text-sm">{row.tail}</p>}
          </div>
        );
      return <p className="text-sm whitespace-pre-wrap">{row.text}</p>;
  }
}

// The thin rail from one row's avatar to the next, which makes the rows read as one timeline.
const RAIL = "before:absolute before:top-8 before:-bottom-1 before:left-[9.5px] before:w-px before:bg-border last:before:hidden";

export function TimelineRow({ row, meId }: { row: Row; meId: ID }) {
  const s = row.speaker;
  const time = (
    <time dateTime={row.at} title={formatDateTime(row.at)} className="ml-auto shrink-0 text-xs text-muted-foreground">
      <Digits>{formatTime(row.at)}</Digits>
    </time>
  );

  // A PA's aside (its outside assistant was away): one muted line, per the spec.
  if (row.kind === "note" && s.type === "pa")
    return (
      <li className={cn("relative flex gap-3 py-2", RAIL)}>
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <Info className="size-3.5" strokeWidth={1.5} aria-hidden />
        </span>
        <p className="min-w-0 flex-1 text-13 text-muted-foreground">
          {row.text} {time}
        </p>
      </li>
    );

  let name: ReactNode;
  let aside: ReactNode = null;
  if (s.type === "manager") {
    name = "Manager";
    aside = row.kind === "summary" ? "closed the request" : row.round ? (row.audience ? `${row.audience}, round ${row.round}` : `proposal ${row.round}`) : row.audience;
  } else if (s.type === "pa") {
    name = `${firstName(s.user)}’s PA`;
  } else {
    name = s.user?.id === meId ? "You" : (s.user?.name ?? "Someone");
  }

  return (
    <li className={cn("relative flex gap-3 py-2", RAIL)}>
      <span className="flex h-5 shrink-0 items-center">
        {s.type === "manager" ? <ManagerMark /> : <UserAvatar user={s.user} size={20} pa={s.type === "pa"} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 text-13 font-medium">{name}</span>
          {aside && <span className="min-w-0 text-xs text-muted-foreground">{aside}</span>}
          {time}
        </div>
        <Body row={row} />
      </div>
    </li>
  );
}

/** The list the rows sit in. */
export function Timeline({ children, className }: { children: ReactNode; className?: string }) {
  return <ol className={cn("mx-auto max-w-3xl wrap-anywhere", className)}>{children}</ol>;
}

/** The last line of a live timeline: who the manager is still waiting for. */
export function WaitingRow({ children, needsMe }: { children: ReactNode; needsMe?: boolean }) {
  return (
    <li className="relative flex gap-3 py-2" aria-live="polite">
      <span className="flex size-5 shrink-0 items-center justify-center">
        {needsMe ? <CircleAlert className="size-4 text-status-attention" aria-hidden /> : <span className="size-2 animate-status-pulse rounded-full bg-status-running" />}
      </span>
      <p className={cn("type-small min-w-0 flex-1", needsMe ? "text-status-attention-text" : "text-muted-foreground")}>{children}</p>
    </li>
  );
}
