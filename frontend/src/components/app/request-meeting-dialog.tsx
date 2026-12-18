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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { dayKey, formatRange } from "@/lib/time";
import { useCurrentProject, useMe } from "@/session";
import { ChoiceCards, type ChoiceCardOption } from "./form-controls";
import { addDays, dayLabel, fromPicker, today, toPicker, windowOf } from "./meeting-window";
import { PeoplePicker } from "./people-picker";

const DURATIONS = [15, 30, 45, 60];
const MODES: ChoiceCardOption<MeetingMode>[] = [
  { value: "brokered", label: "Brokered", description: "The manager asks each PA privately." },
  { value: "channel", label: "Room", description: "PAs and people settle it in one room." },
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

  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState(30);
  const [ids, setIds] = useState<ID[]>([me.id]);
  const [mode, setMode] = useState<MeetingMode>("brokered");
  const [range, setRange] = useState<{ from: string; to: string }>(() => ({ from: today(), to: addDays(today(), 6) }));
  // The exact window of a dragged band, until the user picks days instead.
  const [exact, setExact] = useState<{ start: string; end: string } | null>(null);
  const [picking, setPicking] = useState(false);
  // Start from the defaults each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    const band = defaults?.windowStart && defaults.windowEnd ? { start: defaults.windowStart, end: defaults.windowEnd } : null;
    const fits = band ? (Date.parse(band.end) - Date.parse(band.start)) / 60_000 : 0;
    setTitle(defaults?.title ?? "");
    setDuration(defaults?.duration ?? (band ? ([...DURATIONS].reverse().find((d) => d <= fits) ?? DURATIONS[0]) : 30));
    setIds(defaults?.participantIds ?? [me.id]);
    setMode(defaults?.mode ?? "brokered");
    setExact(band);
    const from = defaults?.from ?? (band ? dayKey(band.start) : today());
    setRange({ from, to: defaults?.to ?? (band ? dayKey(Date.parse(band.end) - 1) : defaults?.from ? from : addDays(today(), 6)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: () => {
      const w = exact ?? windowOf(range.from, range.to);
      return api.requestMeeting({ title: title.trim(), duration_minutes: duration, participant_ids: ids, window_start: w.start, window_end: w.end, project_id: project?.id, mode });
    },
    onSuccess: (m) => {
      rememberMeeting(qc, m, project?.id);
      if (m.channel_id) qc.invalidateQueries({ queryKey: keys.channels(me.id) });
      onOpenChange(false);
      nav(`/meetings?meeting=${m.id}`);
    },
  });
  const ready = title.trim().length > 0 && ids.length >= 2;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Request a meeting</DialogTitle>
          <DialogDescription>A manager with no calendar access asks each person’s PA when they are free.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !create.isPending) create.mutate();
          }}
        >
          <Field label="Title" htmlFor={titleId}>
            <Input id={titleId} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Checkout review with the client" />
          </Field>

          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-4">
            <Field label="Duration">
              <ToggleGroup type="single" variant="outline" value={String(duration)} onValueChange={(v) => v && setDuration(Number(v))} aria-label="Duration in minutes">
                {DURATIONS.map((n) => (
                  <ToggleGroupItem key={n} value={String(n)} className="px-3 font-mono data-[state=on]:bg-primary data-[state=on]:text-primary-foreground" aria-label={`${n} minutes`}>
                    {n}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <Field label="Window">
              <Popover open={picking} onOpenChange={setPicking}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" className="w-full justify-start font-normal">
                    <CalendarDays className="text-muted-foreground" strokeWidth={1.5} />
                    <span className="truncate">{exact ? formatRange(exact.start, exact.end) : range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} – ${dayLabel(range.to)}`}</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-auto p-0">
                  <Calendar
                    mode="range"
                    numberOfMonths={2}
                    weekStartsOn={1}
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
          <DialogFooter>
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
    <div className="grid content-start gap-1.5">
      <label htmlFor={htmlFor} className="text-13 font-medium">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
