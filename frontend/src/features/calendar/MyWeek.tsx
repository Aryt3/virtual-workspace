import { useMemo, useRef, useState } from "react";
import { useInbox } from "@/api/hooks";
import type { Meeting, User } from "@/api/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CollectingChip, EventBlock, HoldBlock, MeetingBlock } from "./blocks";
import { clipToDay, dayBounds, splitMine, useAddEvent, useMyEvents } from "./data";
import { DraftEvent } from "./DraftEvent";
import { TimeGrid, type AllDayItem, type GridBlock, type GridColumn, type GridSelection } from "./TimeGrid";
import { addDays, dayNumber, longDayLabel, offsetLabel, weekdayLabel, weekdayOf, weekStart, workingSpans, zoned, type Day } from "./zone";

interface Props {
  me: User;
  first: Day;
  date: Day;
  days: number;
  now: number;
  meetings: Meeting[];
  onDay(day: Day): void;
}

/** My own calendar, a column per day: events in full, meetings in their three states, and room to draw new ones. */
export function MyWeek({ me, first, date, days, now, meetings, onDay }: Props) {
  const tz = me.timezone;
  const events = useMyEvents(me, first, days);
  const addEvent = useAddEvent(me.id);
  const [draft, setDraft] = useState<GridSelection | null>(null);
  const draftId = useRef(0);

  const dayList = useMemo(() => Array.from({ length: days }, (_, i) => addDays(first, i)), [first, days]);
  const current = zoned(now, tz);
  const inbox = useInbox(me.id);
  const mine = useMemo(() => splitMine(events.data ?? [], meetings, inbox.data ?? []), [events.data, meetings, inbox.data]);

  const minute = Math.floor(now / 60_000) * 60_000;
  const columns = useMemo<GridColumn[]>(() => {
    return dayList.map((day) => {
      const blocks: GridBlock[] = [];
      for (const e of mine.events) {
        const at = clipToDay(e.start, e.end, day, tz);
        if (at) blocks.push({ key: `e:${e.id}`, ...at, past: Date.parse(e.end) <= minute, content: <EventBlock event={e} /> });
      }
      for (const m of mine.scheduled) {
        const at = clipToDay(m.slot_start!, m.slot_end!, day, tz);
        if (at) blocks.push({ key: `m:${m.id}`, ...at, past: Date.parse(m.slot_end!) <= minute, content: <MeetingBlock meeting={m} /> });
      }
      for (const h of mine.holds) {
        const at = clipToDay(h.start, h.end, day, tz);
        if (at) blocks.push({ key: `h:${h.meeting.id}`, ...at, content: <HoldBlock hold={h} /> });
      }
      const isToday = day === current.day;
      const [from, to] = dayBounds(day, tz);
      return {
        key: day,
        blocks,
        working: workingSpans(me, from, to).map(([a, b]) => [a === from ? 0 : zoned(a, tz).minutes, b === to ? 1440 : zoned(b, tz).minutes]),
        now: isToday,
        header: days === 1 ? (
          <div className="grid grid-cols-7" role="group" aria-label="Days this week">
            {Array.from({ length: 7 }, (_, i) => {
              const item = addDays(weekStart(day), i);
              return <DayButton key={item} day={item} today={current.day} onDay={onDay} selected={item === day} />;
            })}
          </div>
        ) : (
          <DayButton day={day} today={current.day} onDay={onDay} />
        ),
      };
    });
  }, [dayList, days, mine, me, tz, current.day, minute, onDay]);

  // A meeting still looking for a slot lies across the days it is searching.
  const allDay = useMemo<AllDayItem[]>(() => {
    const out: AllDayItem[] = [];
    for (const m of mine.searching) {
      const [a, b] = [Date.parse(m.window_start!), Date.parse(m.window_end!)];
      const hit = dayList.map((day, i) => ({ i, bounds: dayBounds(day, tz) })).filter(({ bounds }) => a < bounds[1] && b > bounds[0]);
      if (hit.length) out.push({ key: m.id, from: hit[0].i, to: hit[hit.length - 1].i, content: <CollectingChip meeting={m} /> });
    }
    return out;
  }, [mine.searching, dayList, tz]);

  return (
    <>
      {(events.isError || inbox.isError) && (
        <p role="alert" className="type-small flex items-center gap-2 border-t px-4 py-1 text-destructive">
          Couldn’t load {events.isError ? "your calendar" : "meeting confirmations"}.
          <Button variant="link" size="sm" onClick={() => events.isError ? events.refetch() : inbox.refetch()}>Retry</Button>
        </p>
      )}
      <TimeGrid
        columns={columns}
        focusColumn={date}
        allDay={allDay}
        nowMinutes={dayList.includes(current.day) ? current.minutes : null}
        select="column"
        draft={draft}
        onSelect={(selection) => {
          draftId.current++;
          setDraft(selection);
        }}
        renderDraft={(selection, live) => (
          <DraftEvent
            key={live ? "live" : draftId.current}
            selection={selection}
            live={live}
            onChange={setDraft}
            onClose={() => setDraft(null)}
            onSaved={(event) => {
              addEvent(event);
              setDraft(null);
            }}
          />
        )}
        corner={<span className="font-mono text-xs text-muted-foreground">{offsetLabel(tz, dayBounds(first, tz)[0] + 12 * 3_600_000)}</span>}
      />
    </>
  );
}

function DayButton({ day, today, onDay, selected }: { day: Day; today: Day; onDay(day: Day): void; selected?: boolean }) {
  const current = day === today;
  const active = selected ?? current;
  const weekend = weekdayOf(day) >= 5;
  return (
    <button
      type="button"
      aria-label={`Show ${longDayLabel(day)}`}
      aria-pressed={selected}
      onClick={() => onDay(day)}
      className={cn(
        "calendar-day h-12 w-full outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        active && "bg-brand-subtle/50 hover:bg-brand-subtle",
        selected !== undefined && "@max-2xl/calendar:h-14",
      )}
    >
      <time
        dateTime={day}
        aria-current={current ? "date" : undefined}
        className={cn(
          "flex items-center justify-center gap-1.5",
          selected !== undefined && "@max-2xl/calendar:flex-col @max-2xl/calendar:gap-0",
          (active || current) && "text-brand",
        )}
      >
        <span className={cn("type-title", selected !== undefined && "@max-2xl/calendar:type-meta", !active && !current && (weekend ? "text-muted-foreground" : "text-foreground-secondary"))}>
          {weekdayLabel(day)}
        </span>
        <span className={cn("type-section grid size-7 place-items-center rounded-full tabular-nums", active ? "bg-brand text-brand-foreground" : weekend && "text-muted-foreground")}>
          {dayNumber(day)}
        </span>
      </time>
    </button>
  );
}
