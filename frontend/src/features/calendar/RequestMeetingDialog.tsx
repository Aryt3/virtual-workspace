import { useMutation } from "@tanstack/react-query";
import { CalendarDays, Check } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/client";
import { firstName, useUsers } from "@/api/hooks";
import type { ID, Meeting, MeetingMode } from "@/api/types";
import { ChoiceCards, TimeSelect, UserAvatar, type ChoiceCardOption } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";
import { addDays, atZone, dayToPickerDate, parseHHMM, pickerDateToDay, shortDayLabel, toHHMM, today, zoned, type Day } from "./zone";

/*
 * "Request a meeting", as the calendar needs it: opened from the top bar, or prefilled by dragging across a
 * band where everyone is free. The meetings screen has its own; the two should become one after the merge.
 */

const DURATIONS = [15, 30, 45, 60];
const MODES: ChoiceCardOption<MeetingMode>[] = [
  { value: "brokered", label: "Brokered", description: "The manager asks each PA in private, then books the slot." },
  { value: "channel", label: "Room", description: "The PAs and their people settle it together in one room." },
];

export interface MeetingDraft {
  /** The window to search, as instants. */
  start: number;
  end: number;
  participantIds?: ID[];
}

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  draft?: MeetingDraft | null;
  onCreated(meeting: Meeting): void;
}

export function RequestMeetingDialog({ open, onOpenChange, draft, onCreated }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        {/* Mounted per opening, so each request starts from its own defaults. */}
        {open && <Form draft={draft ?? null} onCancel={() => onOpenChange(false)} onCreated={onCreated} />}
      </DialogContent>
    </Dialog>
  );
}

function Form({ draft, onCancel, onCreated }: { draft: MeetingDraft | null; onCancel(): void; onCreated(meeting: Meeting): void }) {
  const me = useMe();
  const tz = me.timezone;
  const { project } = useCurrentProject();
  const users = useUsers();
  const others = (users.data ?? []).filter((u) => u.id !== me.id);

  const initial = useState(() => {
    if (draft) {
      const a = zoned(draft.start, tz);
      const b = zoned(draft.end - 1, tz);
      const length = (draft.end - draft.start) / 60_000;
      return { from: a.day, to: b.day, fromTime: toHHMM(a.minutes), toTime: toHHMM(zoned(draft.end, tz).minutes), duration: [...DURATIONS].reverse().find((d) => d <= length) ?? 15 };
    }
    // From the next working morning, for a working week.
    const now = zoned(Date.now(), tz);
    const soon = Math.ceil((now.minutes + 15) / 30) * 30;
    const todayStill = soon <= parseHHMM(me.work_end) - 60;
    const from = todayStill ? now.day : addDays(now.day, 1);
    // Never offer the part of today that is already over.
    const fromTime = todayStill && soon > parseHHMM(me.work_start) ? toHHMM(soon) : me.work_start;
    return { from, to: addDays(from, 4), fromTime, toTime: me.work_end, duration: 30 };
  })[0];

  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState(initial.duration);
  const [picked, setPicked] = useState<Set<ID>>(() => new Set(draft?.participantIds?.filter((id) => id !== me.id) ?? []));
  const [from, setFrom] = useState<Day>(initial.from);
  const [to, setTo] = useState<Day>(initial.to);
  const [fromTime, setFromTime] = useState(initial.fromTime);
  const [toTime, setToTime] = useState(initial.toTime);
  const [mode, setMode] = useState<MeetingMode>("brokered");
  const [pickerOpen, setPickerOpen] = useState(false);

  const windowStart = atZone(from, parseHHMM(fromTime), tz);
  const windowEnd = atZone(to, parseHHMM(toTime) || 1440, tz);
  const windowMinutes = (windowEnd.getTime() - windowStart.getTime()) / 60_000;
  const problem = !title.trim()
    ? null
    : picked.size === 0
      ? "Pick at least one other person."
      : windowMinutes <= 0
        ? "The window ends before it starts."
        : windowMinutes < duration
          ? `The window is shorter than ${duration} minutes.`
          : null;
  const ready = !!title.trim() && picked.size > 0 && windowMinutes >= duration;

  const create = useMutation({
    mutationFn: () =>
      api.requestMeeting({
        title: title.trim(),
        duration_minutes: duration,
        participant_ids: [me.id, ...others.filter((u) => picked.has(u.id)).map((u) => u.id)],
        window_start: windowStart.toISOString(),
        window_end: windowEnd.toISOString(),
        project_id: project?.id,
        mode,
      }),
    onSuccess: onCreated,
  });

  const toggle = (id: ID) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !create.isPending) create.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>Request a meeting</DialogTitle>
        <DialogDescription>Each person’s PA offers free slots. Nobody’s calendar is shown to anyone.</DialogDescription>
      </DialogHeader>

      <Field label="Title" htmlFor="rm-title">
        <Input id="rm-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Checkout review" autoFocus autoComplete="off" />
      </Field>

      <Field label="Duration">
        <ToggleGroup type="single" variant="outline" value={String(duration)} onValueChange={(v) => v && setDuration(Number(v))} aria-label="Duration">
          {DURATIONS.map((d) => (
            <ToggleGroupItem key={d} value={String(d)} className="px-3 font-mono" aria-label={`${d} minutes`}>
              {d}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <span className="text-13 text-muted-foreground">minutes</span>
      </Field>

      <Field label="With" stacked>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Participants">
          <span className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-subtle pr-2.5 pl-1.5 text-13 text-muted-foreground">
            <UserAvatar user={me} size={20} />
            You
          </span>
          {others.map((u) => {
            const on = picked.has(u.id);
            return (
              <button
                key={u.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(u.id)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-md border pr-2.5 pl-1.5 text-13 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  on ? "border-brand bg-brand-subtle/60 text-foreground" : "text-foreground-secondary hover:border-border-strong",
                )}
              >
                <UserAvatar user={u} size={20} />
                {firstName(u)}
                {on && <Check className="size-3.5 text-brand" strokeWidth={2} aria-hidden />}
              </button>
            );
          })}
        </div>
      </Field>

      <Field label="Between" stacked>
        <div className="flex flex-wrap items-center gap-2">
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" className="justify-start font-normal">
                <CalendarDays className="text-muted-foreground" strokeWidth={1.5} />
                {from === to ? shortDayLabel(from) : `${shortDayLabel(from)} – ${shortDayLabel(to)}`}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-0">
              <Calendar
                mode="range"
                weekStartsOn={1}
                defaultMonth={dayToPickerDate(from)}
                selected={{ from: dayToPickerDate(from), to: dayToPickerDate(to) }}
                disabled={{ before: dayToPickerDate(today(tz)) }}
                onSelect={(range) => {
                  if (!range?.from) return;
                  setFrom(pickerDateToDay(range.from));
                  setTo(pickerDateToDay(range.to ?? range.from));
                }}
              />
            </PopoverContent>
          </Popover>
          <TimeSelect value={fromTime} onChange={setFromTime} aria-label="Window starts" />
          <span className="text-muted-foreground">to</span>
          <TimeSelect value={toTime} onChange={setToTime} aria-label="Window ends" />
        </div>
      </Field>

      <Field label="How" stacked>
        <ChoiceCards value={mode} onChange={setMode} options={MODES} columns={2} aria-label="How to schedule" />
      </Field>

      {(problem || create.isError) && (
        <p role="alert" className="type-small text-destructive">
          {problem ?? (create.error as Error).message}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={!ready || create.isPending}>{create.isPending ? "Requesting…" : "Request meeting"}</Button>
      </DialogFooter>
    </form>
  );
}

function Field({ label, htmlFor, stacked, children }: { label: string; htmlFor?: string; stacked?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-13 font-medium">
        {label}
      </label>
      {stacked ? children : <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}
