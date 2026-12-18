import { ChevronDown, ChevronLeft, ChevronRight, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useSearchParams } from "react-router-dom";
import { PageActions, RequestMeetingDialog, SegmentedControl } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMe } from "@/session";
import { useMyMeetings } from "./data";
import { MyWeek } from "./MyWeek";
import { TeamDay, type MeetingDraft } from "./TeamDay";
import { useNow } from "./TimeGrid";
import { addDays, dayToPickerDate, isDay, longDayLabel, pickerDateToDay, rangeLabel, shortDayLabel, today, weekNumber, weekStart, type Day } from "./zone";

type View = "mine" | "team";
type Span = "day" | "week";

/**
 * /calendar. "My week" is my own calendar in full; "Team" is one day with a column per person, where
 * colleagues are only ever busy or free. View, span and date live in the URL, so a calendar can be linked.
 * Keys: T today, ← → previous and next, D day, W week.
 */
export function CalendarPage() {
  const me = useMe();
  const tz = me.timezone;
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const [navigating, navigate] = useTransition();

  const view: View = params.get("view") === "team" ? "team" : "mine";
  const span: Span = view === "team" || params.get("span") === "day" ? "day" : "week";
  const todayDay = today(tz, now);
  const paramDate = params.get("date");
  const date: Day = isDay(paramDate) ? paramDate : todayDay;
  const first = span === "week" ? weekStart(date) : date;
  const days = span === "week" ? 7 : 1;

  const update = useCallback(
    (next: { view?: View; span?: Span; date?: Day | null }) =>
      navigate(() => setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          const put = (k: string, v: string | null | undefined, fallback: string) => (v && v !== fallback ? p.set(k, v) : p.delete(k));
          if (next.view) put("view", next.view, "mine");
          if (next.span) put("span", next.span, "week");
          if (next.date !== undefined) put("date", next.date, "");
          return p;
        },
        { replace: true },
      )),
    [navigate, setParams],
  );
  const step = useCallback((n: number) => update({ date: addDays(date, n * days) }), [update, date, days]);
  const showDay = useCallback((day: Day) => update({ date: day, view: "mine", span: "day" }), [update]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=listbox], [role=menu]")) return;
      if (e.key.startsWith("Arrow") && target?.closest("[data-slot=segmented-control]")) return;
      const key = e.key.toLowerCase();
      if (key === "t") update({ date: null });
      else if (key === "arrowleft" || key === "k") step(-1);
      else if (key === "arrowright" || key === "j") step(1);
      else if (key === "d") update({ view: "mine", span: "day" });
      else if (key === "w") update({ view: "mine", span: "week" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [update, step]);

  const { meetings, query } = useMyMeetings(me);
  const [dialog, setDialog] = useState<{ open: boolean; draft: MeetingDraft | null }>({ open: false, draft: null });
  // A dragged band prefills the shared dialog: the people in the columns and exactly that window.
  const defaults = useMemo(
    () =>
      dialog.draft
        ? { participantIds: dialog.draft.participantIds, windowStart: new Date(dialog.draft.start).toISOString(), windowEnd: new Date(dialog.draft.end).toISOString() }
        : undefined,
    [dialog.draft],
  );

  const [jump, setJump] = useState(false);
  const label = span === "week" ? rangeLabel(first, addDays(first, 6)) : longDayLabel(first);
  const compactLabel = span === "week" ? rangeLabel(first, addDays(first, 6), true) : `${shortDayLabel(first)} ${first.slice(0, 4)}`;

  return (
    <div className="@container/calendar flex h-full min-h-0 flex-col">
      <PageActions>
        <Button aria-label="Request a meeting" onClick={() => setDialog({ open: true, draft: null })}>
          <Plus strokeWidth={1.5} />
          <span className="max-[360px]:hidden">Request a meeting</span>
          <span className="min-[360px]:hidden">Meeting</span>
        </Button>
      </PageActions>

      <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-2 px-3 py-3 @lg/calendar:px-5 @xl/calendar:grid-cols-[auto_1fr_auto] @3xl/calendar:gap-x-4 @3xl/calendar:px-6 @3xl/calendar:py-4">
        <div className="flex items-center rounded-md border bg-background @max-xl/calendar:col-start-2 @max-xl/calendar:row-start-1">
          <Hint label={`Previous ${span}`} keys="←">
            <Button variant="ghost" size="icon" aria-label={`Previous ${span}`} onClick={() => step(-1)}>
              <ChevronLeft strokeWidth={1.75} />
            </Button>
          </Hint>
          <Hint label="Today" keys="T">
            <Button variant="ghost" onClick={() => update({ date: null })} className="rounded-none border-x px-2 @lg/calendar:px-3">
              Today
            </Button>
          </Hint>
          <Hint label={`Next ${span}`} keys="→">
            <Button variant="ghost" size="icon" aria-label={`Next ${span}`} onClick={() => step(1)}>
              <ChevronRight strokeWidth={1.75} />
            </Button>
          </Hint>
        </div>
        <div className="flex min-w-0 items-center gap-3 @max-xl/calendar:col-start-1 @max-xl/calendar:row-start-1">
          <Popover open={jump} onOpenChange={setJump}>
            <h1 className="type-section min-w-0 tabular-nums @3xl/calendar:type-page" aria-live="polite">
              <PopoverTrigger asChild>
                <button type="button" className="-mx-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent" aria-label={`${label}. Go to a date`}>
                  <span className="hidden @3xl/calendar:inline">{label}</span>
                  <span className="@3xl/calendar:hidden">{compactLabel}</span>
                  <ChevronDown strokeWidth={1.5} className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </PopoverTrigger>
            </h1>
            <PopoverContent align="start" collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-auto overflow-y-auto p-0">
              <Calendar
                mode="single"
                weekStartsOn={1}
                today={dayToPickerDate(todayDay)}
                defaultMonth={dayToPickerDate(date)}
                selected={dayToPickerDate(date)}
                onSelect={(d) => {
                  if (d) update({ date: pickerDateToDay(d) });
                  setJump(false);
                }}
              />
            </PopoverContent>
          </Popover>
          {span === "week" && <span className="type-meta hidden whitespace-nowrap text-muted-foreground @4xl/calendar:inline">Week {weekNumber(first)}</span>}
        </div>
        <div className="flex items-center justify-between gap-2 @max-xl/calendar:col-span-2">
          <span className="type-meta flex items-center gap-1.5 text-muted-foreground @xl/calendar:hidden @4xl/calendar:mr-2 @4xl/calendar:flex">
            <Lock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
            <span className="hidden @5xl/calendar:inline">{view === "team" ? "You see others’ busy times only" : "Others see busy times only"}</span>
            <span className="@5xl/calendar:hidden">{view === "team" ? "Busy times only" : "Private events"}</span>
          </span>
          <SegmentedControl<Span | "team">
            value={view === "team" ? "team" : span}
            onChange={(v) => update(v === "team" ? { view: "team" } : { view: "mine", span: v })}
            aria-label="Calendar view"
            options={[
              { value: "day", label: "Day" },
              { value: "week", label: "Week" },
              { value: "team", label: "Team" },
            ]}
          />
        </div>
      </div>

      {query.isError && (
        <p role="alert" className="type-small flex items-center gap-2 border-t px-4 py-1 text-destructive">
          Couldn’t load meetings. <Button variant="link" size="sm" onClick={() => query.refetch()}>Retry</Button>
        </p>
      )}
      {view === "mine" ? (
        <MyWeek me={me} first={first} date={date} days={days} now={now} meetings={meetings} onDay={showDay} />
      ) : (
        <TeamDay me={me} day={first} now={now} meetings={meetings} meetingsReady={!navigating && query.isSuccess && !query.isFetching} requesting={dialog.open ? dialog.draft : null} onRequest={(draft) => setDialog({ open: true, draft })} />
      )}

      <RequestMeetingDialog open={dialog.open} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} defaults={defaults} />
    </div>
  );
}

function Hint({ label, keys, children }: { label: string; keys: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>
        {label} <kbd className="ml-1 font-mono opacity-70">{keys}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}
