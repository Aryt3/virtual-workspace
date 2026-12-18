import { ChevronLeft, ChevronRight, Lock, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import type { Meeting } from "@/api/types";
import { PageActions } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMe } from "@/session";
import { useMyMeetings } from "./data";
import { MyWeek } from "./MyWeek";
import { RequestMeetingDialog, type MeetingDraft } from "./RequestMeetingDialog";
import { TeamDay } from "./TeamDay";
import { useNow } from "./TimeGrid";
import { addDays, dayToPickerDate, isDay, longDayLabel, pickerDateToDay, rangeLabel, today, weekNumber, weekStart, zoned, type Day } from "./zone";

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

  const view: View = params.get("view") === "team" ? "team" : "mine";
  const span: Span = view === "team" || params.get("span") === "day" ? "day" : "week";
  const todayDay = today(tz, now);
  const paramDate = params.get("date");
  const date: Day = isDay(paramDate) ? paramDate : todayDay;
  const first = span === "week" ? weekStart(date) : date;
  const days = span === "week" ? 7 : 1;

  const update = useCallback(
    (next: { view?: View; span?: Span; date?: Day | null }) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          const put = (k: string, v: string | null | undefined, fallback: string) => (v && v !== fallback ? p.set(k, v) : p.delete(k));
          if (next.view) put("view", next.view, "mine");
          if (next.span) put("span", next.span, "week");
          if (next.date !== undefined) put("date", next.date, "");
          return p;
        },
        { replace: true },
      ),
    [setParams],
  );
  const step = useCallback((n: number) => update({ date: addDays(date, n * days) }), [update, date, days]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=listbox], [role=menu]")) return;
      const key = e.key.toLowerCase();
      if (key === "t") update({ date: null });
      else if (key === "arrowleft" || key === "k") step(-1);
      else if (key === "arrowright" || key === "j") step(1);
      else if (key === "d" && view === "mine") update({ span: "day" });
      else if (key === "w" && view === "mine") update({ span: "week" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [update, step, view]);

  const { meetings, apply } = useMyMeetings(me);
  const [dialog, setDialog] = useState<{ open: boolean; draft: MeetingDraft | null }>({ open: false, draft: null });

  const onCreated = (meeting: Meeting) => {
    apply(meeting);
    setDialog({ open: false, draft: null });
    // Bring the days being searched into view, so the request can be watched turning into a slot.
    if (meeting.window_start) {
      const start = zoned(meeting.window_start, tz).day;
      if (start < first || start > addDays(first, days - 1)) update({ date: start });
    }
    toast("Finding a time", {
      description: `The PAs are comparing free slots for “${meeting.title}”.`,
      action: (
        <Button asChild size="sm" variant="outline" className="ml-auto">
          <Link to={`/meetings?meeting=${meeting.id}`}>Watch</Link>
        </Button>
      ),
    });
  };

  const [jump, setJump] = useState(false);
  const label = span === "week" ? rangeLabel(first, addDays(first, 6)) : longDayLabel(first);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageActions>
        <Button onClick={() => setDialog({ open: true, draft: null })}>
          <Plus strokeWidth={1.5} />
          Request a meeting
        </Button>
      </PageActions>

      <div className="grid gap-2 px-6 pt-4 pb-3">
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-1">
            <Hint label="Today" keys="T">
              <Button variant="outline" onClick={() => update({ date: null })} disabled={date === todayDay} className="mr-1">
                Today
              </Button>
            </Hint>
            <Hint label={span === "week" ? "Previous week" : "Previous day"} keys="←">
              <Button variant="ghost" size="icon" aria-label={span === "week" ? "Previous week" : "Previous day"} onClick={() => step(-1)}>
                <ChevronLeft strokeWidth={1.5} />
              </Button>
            </Hint>
            <Hint label={span === "week" ? "Next week" : "Next day"} keys="→">
              <Button variant="ghost" size="icon" aria-label={span === "week" ? "Next week" : "Next day"} onClick={() => step(1)}>
                <ChevronRight strokeWidth={1.5} />
              </Button>
            </Hint>
          </div>
          <Popover open={jump} onOpenChange={setJump}>
            <PopoverTrigger asChild>
              <button type="button" className="-mx-1.5 rounded-md px-1.5 outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent" aria-label={`${label}. Go to a date`}>
                <h1 className="type-page tabular-nums">{label}</h1>
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-auto p-0">
              <Calendar
                mode="single"
                weekStartsOn={1}
                defaultMonth={dayToPickerDate(date)}
                selected={dayToPickerDate(date)}
                onSelect={(d) => {
                  if (d) update({ date: pickerDateToDay(d) });
                  setJump(false);
                }}
              />
            </PopoverContent>
          </Popover>
          {span === "week" && <span className="font-mono text-xs text-muted-foreground">W{weekNumber(first)}</span>}

          <div className="ml-auto flex items-center gap-2">
            {view === "mine" && (
              <ToggleGroup type="single" variant="outline" value={span} onValueChange={(v) => v && update({ span: v as Span })} aria-label="Range">
                <ToggleGroupItem value="day" className="px-3">
                  Day
                </ToggleGroupItem>
                <ToggleGroupItem value="week" className="px-3">
                  Week
                </ToggleGroupItem>
              </ToggleGroup>
            )}
            <Tabs value={view} onValueChange={(v) => update({ view: v as View })}>
              <TabsList>
                <TabsTrigger value="mine">My week</TabsTrigger>
                <TabsTrigger value="team">Team</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>
        <p className="type-small flex items-center gap-1.5 text-muted-foreground">
          <Lock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
          Calendars stay with their owner’s PA. You see free and busy only.
        </p>
      </div>

      {view === "mine" ? (
        <MyWeek me={me} first={first} days={days} now={now} meetings={meetings} />
      ) : (
        <TeamDay me={me} day={first} now={now} meetings={meetings} requesting={dialog.open ? dialog.draft : null} onRequest={(draft) => setDialog({ open: true, draft })} />
      )}

      <RequestMeetingDialog open={dialog.open} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} draft={dialog.draft} onCreated={onCreated} />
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
