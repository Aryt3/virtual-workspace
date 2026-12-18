import { useMemo, useRef, useState } from "react";
import { useInbox } from "@/api/hooks";
import type { Meeting, User } from "@/api/types";
import { cn } from "@/lib/utils";
import { CollectingChip, EventBlock, HoldBlock, MeetingBlock } from "./blocks";
import { clipToDay, dayBounds, splitMine, useAddEvent, useMyEvents } from "./data";
import { DraftEvent } from "./DraftEvent";
import { TimeGrid, type AllDayItem, type GridBlock, type GridColumn, type GridSelection } from "./TimeGrid";
import { addDays, dayNumber, offsetLabel, parseHHMM, weekdayLabel, weekdayOf, zoned, type Day } from "./zone";

interface Props {
  me: User;
  first: Day;
  days: number;
  now: number;
  meetings: Meeting[];
}

/** My own calendar, a column per day: events in full, meetings in their three states, and room to draw new ones. */
export function MyWeek({ me, first, days, now, meetings }: Props) {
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
    const work: [number, number] = [parseHHMM(me.work_start), parseHHMM(me.work_end)];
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
      return {
        key: day,
        blocks,
        working: weekdayOf(day) < 5 && work[1] > work[0] ? [work] : [],
        now: isToday,
        header: (
          <div className="flex items-center gap-1.5 px-2 py-2">
            <span className={cn("text-xs font-medium", isToday ? "text-brand" : "text-muted-foreground")}>{weekdayLabel(day)}</span>
            <span className={cn("rounded-md px-1 text-sm font-medium tabular-nums", isToday && "bg-brand text-brand-foreground")}>{dayNumber(day)}</span>
          </div>
        ),
      };
    });
  }, [dayList, mine, me.work_start, me.work_end, tz, current.day, minute]);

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
    <TimeGrid
      columns={columns}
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
      minColumnWidth={days === 1 ? 320 : 112}
      corner={<span className="font-mono text-xs text-muted-foreground">{offsetLabel(tz, dayBounds(first, tz)[0] + 12 * 3_600_000)}</span>}
    />
  );
}
