import { ArrowRight, Lock, NotebookText, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { firstName, useUserMap } from "@/api/hooks";
import type { CalendarEvent, Meeting, User } from "@/api/types";
import { Digits, DecisionActions, formatRange, formatTime, StatusBadge, StatusDot, UserAvatarGroup, UserLabel } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Hold } from "./data";
import { DeleteEvent, EditEvent } from "./EditEvent";
import { EventPopover } from "./EventPopover";
import { toHHMM } from "./zone";
import "./blocks.css";

/*
 * What sits on the grid. Four looks, each meaning one thing:
 *   accent tint + left bar   my own event
 *   solid accent             a scheduled meeting
 *   amber dashed + hatching  a hold waiting for confirmation
 *   zinc hatching            a colleague is busy (and that is all anyone may know)
 */

const BLOCK = "calendar-block flex h-full w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50";

function Lines({ title, start, end, hold, children }: { title: string; start: string; end: string; hold?: boolean; children?: ReactNode }) {
  return (
    <>
      <span className="calendar-title type-meta truncate">
        {hold && <span className="mr-1.5 font-semibold">Hold</span>}{title}
      </span>
      <span className="calendar-time flex shrink-0 items-center gap-2 font-mono text-xs">
        <span className="whitespace-nowrap">
          <time dateTime={start}>{formatTime(start)}</time>
          <time dateTime={end}>–{formatTime(end)}</time>
        </span>
        {children}
      </span>
    </>
  );
}

// ---- my own event ------------------------------------------------------------------------------------

export function EventBlock({ event }: { event: CalendarEvent }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  // An event a scheduled meeting wrote follows the meeting; it is not changed here.
  const editable = !event.meeting_id && event.source !== "meeting";
  const close = () => {
    setOpen(false);
    setMode("view");
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setMode("view");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-block="event"
          aria-label={`${event.title} · ${formatRange(event.start, event.end)}`}
          className={cn(BLOCK, "border-l-2 border-brand bg-brand-subtle text-foreground")}
        >
          <Lines title={event.title} start={event.start} end={event.end} />
        </button>
      </PopoverTrigger>
      <EventPopover>
        {mode === "edit" && <EditEvent event={event} onDone={close} />}
        {mode === "delete" && <DeleteEvent event={event} onCancel={() => setMode("view")} onDone={close} />}
        {mode === "view" && (
          <Detail title={event.title} when={formatRange(event.start, event.end)}>
            {event.attendees.length > 0 && (
              <Row icon={Users}>
                <span>{event.attendees.join(", ")}</span>
              </Row>
            )}
            {event.notes && (
              <Row icon={NotebookText}>
                <span className="whitespace-pre-wrap">{event.notes}</span>
              </Row>
            )}
            <Row icon={Lock}>
              <span className="text-muted-foreground">{editable ? "Only you and your PA see this event. Others see “Busy”." : "This event follows its scheduled meeting."}</span>
            </Row>
            {editable && (
              <div className="flex items-center justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setMode("delete")}>
                  Delete
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setMode("edit")}>
                  Edit
                </Button>
              </div>
            )}
          </Detail>
        )}
      </EventPopover>
    </Popover>
  );
}

// ---- meetings ------------------------------------------------------------------------------------------

function useParticipants(meeting: Meeting): User[] {
  const users = useUserMap();
  return meeting.participant_ids.map((id) => users.get(id)).filter((u): u is User => !!u);
}

function MeetingLink({ meeting, label }: { meeting: Meeting; label: string }) {
  return (
    <Link to={`/meetings?meeting=${meeting.id}`} className="inline-flex items-center gap-1 text-13 text-brand underline-offset-4 hover:underline">
      {label}
      <ArrowRight className="size-3.5" strokeWidth={1.5} aria-hidden />
    </Link>
  );
}

function People({ people }: { people: User[] }) {
  return (
    <ul className="grid gap-1.5">
      {people.map((u) => (
        <li key={u.id}>
          <UserLabel user={u} />
        </li>
      ))}
    </ul>
  );
}

/** A scheduled meeting: the one solid block on the calendar. */
export function MeetingBlock({ meeting }: { meeting: Meeting }) {
  const people = useParticipants(meeting);
  const [start, end] = [meeting.slot_start!, meeting.slot_end!];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-block="meeting" aria-label={`Scheduled meeting: ${meeting.title} · ${formatRange(start, end)}`} className={cn(BLOCK, "bg-brand text-brand-foreground hover:bg-brand-hover data-[state=open]:bg-brand-hover")}>
          <Lines title={meeting.title} start={start} end={end}>
            <UserAvatarGroup users={people} size={16} max={3} className="ml-auto shrink-0 [&>*]:ring-1 [&>*]:ring-brand" />
          </Lines>
        </button>
      </PopoverTrigger>
      <EventPopover>
        <Detail title={meeting.title} when={formatRange(start, end)} badge={<StatusBadge status="scheduled" />}>
          <People people={people} />
          <MeetingLink meeting={meeting} label="Open meeting" />
        </Detail>
      </EventPopover>
    </Popover>
  );
}

/** A proposed slot nobody has confirmed yet: dashed, hatched, amber. Answerable right here. */
export function HoldBlock({ hold }: { hold: Hold }) {
  const { meeting, start, end, decision } = hold;
  const people = useParticipants(meeting);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-block="hold"
          aria-label={`Hold: ${meeting.title} · ${formatRange(start, end)}`}
          className={cn(BLOCK, "border border-dashed border-status-attention bg-hatch-attention text-status-attention-text hover:border-solid data-[state=open]:border-solid")}
        >
          <Lines title={meeting.title} start={start} end={end} hold />
        </button>
      </PopoverTrigger>
      <EventPopover>
        <Detail title={meeting.title} when={formatRange(start, end)} badge={<StatusBadge status="confirming" label="Hold · awaiting confirmation" />}>
          <People people={people} />
          {decision ? (
            <div className="grid gap-2 rounded-lg border border-status-attention-border bg-status-attention-subtle p-2.5">
              <p className="text-13 text-status-attention-text">{decision.question}</p>
              <DecisionActions decision={decision} size="sm" />
            </div>
          ) : (
            <p className="type-small text-muted-foreground">Nothing for you to do. The slot is held until everyone has confirmed.</p>
          )}
          <MeetingLink meeting={meeting} label="How the PAs arranged this" />
        </Detail>
      </EventPopover>
    </Popover>
  );
}

/** Still looking for a slot: a chip in the all-day row across the days being searched. */
export function CollectingChip({ meeting }: { meeting: Meeting }) {
  const people = useParticipants(meeting);
  const label = meeting.status === "confirming" ? "Confirming a slot" : "Finding a time";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-block="collecting"
          aria-label={`${label}: ${meeting.title}`}
          className="@container/request type-meta flex h-7 w-full min-w-0 items-center gap-2 rounded-md bg-brand-subtle px-2 text-left outline-none transition-colors hover:bg-brand/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-brand/15"
        >
          <StatusDot status="collecting" label={label} />
          <span className="hidden shrink-0 text-brand-hover @3xs/request:inline">{label}</span>
          <span className="truncate font-medium">{meeting.title}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-4 wrap-anywhere">
        <Detail
          title={meeting.title}
          when={meeting.window_start && meeting.window_end ? `Between ${formatRange(meeting.window_start, meeting.window_end)}` : undefined}
          badge={<StatusBadge status="collecting" label={label} />}
        >
          <p className="type-small text-muted-foreground">
            {meeting.status === "confirming"
              ? "The manager has proposed a slot and each PA is checking it with their person."
              : `The manager is asking each PA when their person is free${meeting.duration_minutes ? ` for ${meeting.duration_minutes} minutes` : ""}.`}{" "}
            It sees free slots, never calendars.
          </p>
          <People people={people} />
          <MeetingLink meeting={meeting} label="Watch the PAs negotiate" />
        </Detail>
      </PopoverContent>
    </Popover>
  );
}

// ---- a colleague's time --------------------------------------------------------------------------------

/** No event details and no click target, even when this block overlaps one of my meetings. */
export function BusyBlock({ person, start, end }: { person: User; start: number; end: number }) {
  const time = `${toHHMM(start)}–${toHHMM(end)}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div data-block="busy" role="img" aria-label={`${person.name} busy ${time}`} className="calendar-busy flex h-full w-full cursor-default items-center overflow-hidden rounded-md border border-border-strong bg-hatch px-1.5 text-foreground-secondary">
          <span className="type-meta flex items-center gap-1.5 rounded-sm bg-subtle px-1">
            <Lock className="size-3" strokeWidth={1.75} aria-hidden />Busy
            <span className="font-mono font-normal">{time}</span>
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent>{firstName(person)} is busy · {time}</TooltipContent>
    </Tooltip>
  );
}

// ---- popover body --------------------------------------------------------------------------------------

function Detail({ title, when, badge, children }: { title: string; when?: string; badge?: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        {badge && <div>{badge}</div>}
        <p className="type-title">{title}</p>
        {when && (
          <p className="text-13 text-foreground-secondary">
            <Digits>{when}</Digits>
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

function Row({ icon: Icon, children }: { icon: typeof Lock; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2 text-13">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
