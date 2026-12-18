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

/*
 * What sits on the grid. Four looks, each meaning one thing:
 *   accent tint + left bar   my own event
 *   solid accent             a scheduled meeting
 *   amber dashed + hatching  a hold waiting for confirmation
 *   zinc hatching            a colleague is busy (and that is all anyone may know)
 */

const BLOCK = "flex h-full w-full min-w-0 overflow-hidden text-left text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * How much room a block has, from its length. Two lines need 40px with their padding and an hour is about 51px
 * tall, so anything under 50 minutes gets one centred line; that keeps even padding above and below the text.
 */
const ROUND = { tiny: "rounded-sm", line: "rounded-md", full: "rounded-md" };

function density(start: string, end: string): "tiny" | "line" | "full" {
  const minutes = (Date.parse(end) - Date.parse(start)) / 60_000;
  return minutes <= 20 ? "tiny" : minutes < 50 ? "line" : "full";
}

function Lines({ title, time, size, timeClass, children }: { title: string; time: string; size: "tiny" | "line" | "full"; timeClass: string; children?: ReactNode }) {
  if (size !== "full")
    return (
      <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 px-1.5", size === "tiny" ? "leading-none" : "leading-4")}>
        <span className="truncate font-medium">{title}</span>
        <span className={cn("shrink-0 font-mono", timeClass)}>{time}</span>
      </span>
    );
  return (
    <span className="flex min-w-0 flex-1 flex-col px-1.5 py-1 leading-4 [&>*]:shrink-0">
      <span className="truncate font-medium">{title}</span>
      <span className={cn("truncate font-mono", timeClass)}>{time}</span>
      {children}
    </span>
  );
}

const span = (start: string, end: string) => `${formatTime(start)}–${formatTime(end)}`;

// ---- my own event ------------------------------------------------------------------------------------

export function EventBlock({ event }: { event: CalendarEvent }) {
  const size = density(event.start, event.end);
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
          className={cn(BLOCK, ROUND[size], "border-l-2 border-brand bg-brand-subtle text-foreground hover:bg-brand/15 data-[state=open]:bg-brand/15")}
        >
          <Lines title={event.title} time={size === "full" ? span(event.start, event.end) : formatTime(event.start)} size={size} timeClass="text-brand" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-72 p-3">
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
              <span className="text-muted-foreground">Only you and your PA see this. Others see “Busy”.</span>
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
      </PopoverContent>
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
  const size = density(start, end);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-block="meeting" className={cn(BLOCK, ROUND[size], "bg-brand text-brand-foreground hover:bg-brand-hover data-[state=open]:bg-brand-hover")}>
          {size === "full" ? (
            <span className="flex min-w-0 flex-1 flex-col px-1.5 py-1 leading-4 [&>*]:shrink-0">
              <span className="truncate font-medium">{meeting.title}</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-mono text-brand-foreground/80">{span(start, end)}</span>
                <UserAvatarGroup users={people} size={16} max={3} className="ml-auto shrink-0 [&>*]:ring-1 [&>*]:ring-brand" />
              </span>
            </span>
          ) : (
            <Lines title={meeting.title} time={formatTime(start)} size={size} timeClass="text-brand-foreground/80" />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-72 p-3">
        <Detail title={meeting.title} when={formatRange(start, end)} badge={<StatusBadge status="scheduled" />}>
          <People people={people} />
          <MeetingLink meeting={meeting} label="Open meeting" />
        </Detail>
      </PopoverContent>
    </Popover>
  );
}

/** A proposed slot nobody has confirmed yet: dashed, hatched, amber. Answerable right here. */
export function HoldBlock({ hold }: { hold: Hold }) {
  const { meeting, start, end, decision } = hold;
  const people = useParticipants(meeting);
  const size = density(start, end);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-block="hold"
          className={cn(BLOCK, ROUND[size], "border border-dashed border-status-attention bg-hatch-attention text-status-attention-text hover:border-solid data-[state=open]:border-solid")}
        >
          {size === "full" ? (
            <span className="flex min-w-0 flex-1 flex-col px-1.5 py-1 leading-4 [&>*]:shrink-0">
              <span className="truncate font-medium">{meeting.title}</span>
              <span className="truncate">Hold · awaiting confirmation</span>
              <span className="truncate font-mono">{span(start, end)}</span>
            </span>
          ) : (
            <span className={cn("flex min-w-0 flex-1 items-center gap-1.5 px-1.5", size === "tiny" ? "leading-none" : "leading-4")}>
              <span className="shrink-0 font-medium">Hold</span>
              <span className="truncate">{meeting.title}</span>
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-80 p-3">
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
      </PopoverContent>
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
          className="flex h-6 w-full min-w-0 items-center gap-1.5 rounded-md bg-brand-subtle px-1.5 text-left text-xs outline-none transition-colors hover:bg-brand/15 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-brand/15"
        >
          <StatusDot status="collecting" label={label} />
          <span className="shrink-0 text-brand">{label}</span>
          <span className="truncate font-medium">{meeting.title}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="w-80 p-3">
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

/**
 * Flat, hatched, not clickable. There is nothing behind it to open. `label` says where the word goes:
 * "bottom" is for a block whose top the now-line is crossing, so the line never strikes the word through.
 */
export function BusyBlock({ person, label = "top" }: { person: User; label?: "top" | "bottom" | false }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div data-block="busy" aria-label="Busy" className={cn("flex h-full w-full cursor-default overflow-hidden border border-border-strong bg-hatch-busy px-1.5 text-xs leading-4 font-medium text-foreground-secondary", label ? "rounded-md" : "rounded-sm")}>
          {/* The label sits on a plain chip so the hatching (and the now-line) never runs through the word. */}
          {label && <span className={cn("h-4 truncate rounded-sm bg-muted px-1", label === "bottom" ? "mt-auto mb-0.5" : "mt-0.5")}>Busy</span>}
        </div>
      </TooltipTrigger>
      <TooltipContent>Only {firstName(person)}’s PA can see the details</TooltipContent>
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
