import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { DateRange } from "react-day-picker";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { keys, useUsers } from "@/api/hooks";
import type { ID, Meeting, MeetingMode } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DURATIONS, meetingWindow } from "@/features/calendar/scheduling";
import { useIsMobile } from "@/hooks/use-mobile";
import { dayKey, formatRange, formatTime, zoneLabel } from "@/lib/time";
import { useCurrentProject, useMe } from "@/session";
import { ChoiceCards, SegmentedControl, type ChoiceCardOption } from "./form-controls";
import { addDays, dayLabel, fromPicker, today, toPicker, windowOf } from "./meeting-window";
import { PeoplePicker } from "./people-picker";

/** Meeting length in minutes. The only duration control: use it wherever a length is picked. */
export function DurationToggle({ value, onChange, options = DURATIONS }: { value: number; onChange(next: number): void; options?: number[] }) {
  return <SegmentedControl mono value={String(value)} onChange={(v) => onChange(Number(v))} aria-label="Duration in minutes" options={options.map((n) => ({ value: String(n), label: String(n), "aria-label": `${n} minutes` }))} />;
}
const MODES: ChoiceCardOption<MeetingMode>[] = [
  { value: "brokered", label: "Brokered", description: "The manager asks each PA separately." },
  { value: "channel", label: "Room", description: "People and PAs discuss times together." },
];

export interface MeetingDefaults {
  title?: string;
  duration?: number;
  participantIds?: ID[];
  /** Day keys ("YYYY-MM-DD") in the user's time zone. */
  from?: string;
  to?: string;
  /**
   * An exact window to search, as ISO instants: a band dragged on the team calendar. It wins over `from`/`to`
   * until the user picks other days. Without `duration`, the longest standard length that fits is preselected.
   */
  windowStart?: string;
  windowEnd?: string;
  mode?: MeetingMode;
}

/** Put a meeting into the list caches without overwriting a newer copy a live event already brought. */
export function rememberMeeting(qc: ReturnType<typeof useQueryClient>, m: Meeting, projectId: ID | undefined) {
  const newer = (old: Meeting | undefined) => (old && old.log.length > m.log.length ? old : m);
  qc.setQueryData<Meeting>(["meeting", m.id], newer);
  qc.setQueryData<Meeting[]>(keys.meetings(projectId), (l) => {
    if (!l) return l;
    return l.some((x) => x.id === m.id) ? l.map((x) => (x.id === m.id ? newer(x) : x)) : [m, ...l];
  });
}

/**
 * "Request a meeting", the one dialog for it. On submit it opens the new meeting, so whoever is watching
 * sees it negotiate live. Self-contained: any screen can mount it (the meetings page does as is, the calendar
 * with the people and the window of a dragged band as `defaults`).
 */
export function RequestMeetingDialog({ open, onOpenChange, defaults }: { open: boolean; onOpenChange(open: boolean): void; defaults?: MeetingDefaults }) {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { project } = useCurrentProject();
  const users = useUsers().data ?? [];
  const titleId = useId();
  const mobile = useIsMobile();

  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState(30);
  const [ids, setIds] = useState<ID[]>([me.id]);
  const [mode, setMode] = useState<MeetingMode>("brokered");
  const [range, setRange] = useState<{ from: string; to: string }>(() => ({ from: today(), to: addDays(today(), 6) }));
  // The exact window of a dragged band, until the user picks days instead.
  const [exact, setExact] = useState<{ start: string; end: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [now, setNow] = useState(Date.now);

  // Start from the defaults each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    const band = defaults?.windowStart && defaults.windowEnd ? { start: defaults.windowStart, end: defaults.windowEnd } : null;
    const from = defaults?.from ?? (band ? dayKey(band.start) : today());
    const to = defaults?.to ?? (band ? dayKey(Date.parse(band.end) - 1) : defaults?.from ? from : addDays(today(), 6));
    const { start, end } = band ?? windowOf(from, to);
    const { durations } = meetingWindow(Date.parse(start), Date.parse(end), Date.now());
    const preferred = defaults?.duration ?? (band ? 60 : 30);
    setTitle(defaults?.title ?? "");
    setDuration(durations.includes(preferred) ? preferred : (durations.at(-1) ?? 30));
    setIds(defaults?.participantIds ?? [me.id]);
    setMode(defaults?.mode ?? "brokered");
    setExact(band);
    setRange({ from, to });
    setPicking(false);
    if (create.isError) create.reset();
    const refresh = () => setNow(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: () => {
      const w = exact ?? windowOf(range.from, range.to);
      // A half-hour boundary may have passed since the dialog was rendered.
      const current = Date.now();
      if (!meetingWindow(Date.parse(w.start), Date.parse(w.end), current).durations.includes(duration)) {
        setNow(current);
        throw new Error("That time no longer fits. Check the window before trying again.");
      }
      return api.requestMeeting({ title: title.trim(), duration_minutes: duration, participant_ids: ids, window_start: w.start, window_end: w.end, project_id: project?.id, mode });
    },
    onSuccess: (m) => {
      rememberMeeting(qc, m, project?.id);
      if (m.channel_id) qc.invalidateQueries({ queryKey: keys.channels(me.id) });
      onOpenChange(false);
      nav(`/meetings?meeting=${m.id}`);
    },
  });
  const search = exact ?? windowOf(range.from, range.to);
  const { first, durations } = meetingWindow(Date.parse(search.start), Date.parse(search.end), now);
  const fits = durations.includes(duration);
  const ready = title.trim().length > 0 && ids.length >= 2 && fits;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-1.5rem)] grid-cols-1 overflow-y-auto p-4 sm:max-w-xl sm:p-6">
        <DialogHeader className="pr-4 text-left">
          <DialogTitle>Request a meeting</DialogTitle>
          <DialogDescription className="type-small">
            Workspace members can see each person’s free times in the meeting transcript{mode === "channel" ? " and read room messages" : ""}. Private calendar events stay hidden.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 grid-cols-1 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !create.isPending) create.mutate();
          }}
        >
          <Field label="Title" htmlFor={titleId}>
            <Input id={titleId} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Checkout review with the client" />
          </Field>

          <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">
            <Field label="Duration (min)">
              {durations.length ? <DurationToggle value={duration} onChange={setDuration} options={durations} /> : <span className="type-small text-muted-foreground">No fit</span>}
            </Field>
            <Field label={`Window · ${zoneLabel(me.timezone)}`}>
              <Popover open={picking} onOpenChange={setPicking}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" className="w-full justify-start font-normal">
                    <CalendarDays className="text-muted-foreground" strokeWidth={1.5} />
                    <span className="truncate">{exact ? formatRange(exact.start, exact.end) : range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} – ${dayLabel(range.to)}`}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-auto overflow-y-auto p-0">
                  <Calendar
                    mode="range"
                    numberOfMonths={mobile ? 1 : 2}
                    weekStartsOn={1}
                    today={toPicker(today())}
                    defaultMonth={toPicker(range.from)}
                    selected={{ from: toPicker(range.from), to: toPicker(range.to) }}
                    disabled={{ before: toPicker(today()) }}
                    onSelect={(next: DateRange | undefined) => {
                      if (!next?.from) return;
                      setExact(null);
                      setRange({ from: fromPicker(next.from), to: fromPicker(next.to ?? next.from) });
                    }}
                  />
                </PopoverContent>
              </Popover>
            </Field>
            {!fits ? (
              <p role="alert" className="type-small col-span-full text-destructive">
                {durations.length ? "Choose a shorter duration or change the window." : "No start on the 30-minute schedule fits. Choose a wider window."}
              </p>
            ) : exact && first > Date.parse(exact.start) ? (
              <p className="type-small col-span-full text-muted-foreground">
                Starts are 30 minutes apart. The first possible start is <span className="font-mono">{formatTime(first)}</span>.
              </p>
            ) : null}
          </div>

          <Field label="Participants" hint={ids.length < 2 ? "Pick at least two people." : undefined}>
            <PeoplePicker users={users} value={ids} onChange={setIds} meId={me.id} aria-label="Participants" />
          </Field>

          <Field label="How the PAs coordinate">
            <ChoiceCards value={mode} onChange={setMode} options={MODES} columns={2} aria-label="How the PAs coordinate" />
          </Field>

          {create.isError && (
            <p role="alert" className="type-small text-destructive">
              {(create.error as Error).message}
            </p>
          )}
          <DialogFooter className="flex-row justify-end">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || create.isPending}>
              {create.isPending ? "Asking the PAs…" : "Find a time"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-1 content-start gap-1.5">
      <label htmlFor={htmlFor} className="text-13 font-medium">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
