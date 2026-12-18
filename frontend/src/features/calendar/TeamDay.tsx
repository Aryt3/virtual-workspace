import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "@/api/client";
import { firstName, keys, useInbox, useUsers } from "@/api/hooks";
import type { ID, Meeting, User } from "@/api/types";
import { formatHours, UserAvatar, zoneLabel } from "@/components/app";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BusyBlock, CollectingChip, EventBlock, HoldBlock, MeetingBlock } from "./blocks";
import { clipToDay, dayBounds, splitMine, useMyEvents } from "./data";
import { TimeGrid, type AllDayItem, type GridBlock, type GridColumn, type GridSelection } from "./TimeGrid";
import { atZone, intersectSpans, mergeSpans, offsetLabel, subtractSpans, toHHMM, workingSpans, zoned, type Day, type Span } from "./zone";

const QUARTER = 15 * 60_000;

/** A band dragged where everyone is free: the window to search, as instants, and who is in the columns. */
export interface MeetingDraft {
  start: number;
  end: number;
  participantIds: ID[];
}

interface Props {
  me: User;
  day: Day;
  now: number;
  meetings: Meeting[];
  /** The band being turned into a request, kept on the grid while the dialog is open. */
  requesting: MeetingDraft | null;
  onRequest(draft: MeetingDraft): void;
}

/**
 * One day, a column per person, all on my clock. My column is my calendar; a colleague's shows when they are
 * busy and nothing else, because that is all the API returns. Where everyone is free and at work the grid is
 * tinted, and dragging there starts a meeting request.
 */
export function TeamDay({ me, day, now, meetings, requesting, onRequest }: Props) {
  const tz = me.timezone;
  const users = useUsers();
  const people = useMemo(() => {
    const others = (users.data ?? []).filter((u) => u.id !== me.id).sort((a, b) => a.name.localeCompare(b.name));
    return [me, ...others];
  }, [users.data, me]);
  const others = people.slice(1);

  const [from, to] = dayBounds(day, tz);
  const [startIso, endIso] = [new Date(from).toISOString(), new Date(to).toISOString()];
  const otherIds = others.map((u) => u.id);
  const availability = useQuery({
    queryKey: keys.availability(otherIds, startIso, endIso),
    queryFn: () => api.availability(otherIds, startIso, endIso),
    enabled: otherIds.length > 0,
    placeholderData: keepPreviousData,
  });
  const events = useMyEvents(me, day, 1);
  const inbox = useInbox(me.id);
  const mine = useMemo(() => splitMine(events.data ?? [], meetings, inbox.data ?? []), [events.data, meetings, inbox.data]);
  const current = zoned(now, tz);

  // Busy time per person as instants: mine from my own calendar, everyone else's from the busy-only route.
  const busy = useMemo(() => {
    const map = new Map<string, Span[]>();
    const own: Span[] = [
      ...mine.events.map((e): Span => [Date.parse(e.start), Date.parse(e.end)]),
      ...mine.scheduled.map((m): Span => [Date.parse(m.slot_start!), Date.parse(m.slot_end!)]),
      ...mine.holds.map((h): Span => [Date.parse(h.start), Date.parse(h.end)]),
    ];
    map.set(me.id, mergeSpans(own));
    for (const u of others) map.set(u.id, mergeSpans((availability.data?.busy[u.id] ?? []).map((b): Span => [Date.parse(b.start), Date.parse(b.end)])));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, availability.data, otherIds.join(","), me.id]);

  const minutes = (spans: Span[]) =>
    spans.map(([a, b]): [number, number] => [a <= from ? 0 : zoned(a, tz).minutes, b >= to ? 1440 : zoned(b, tz).minutes]).filter(([a, b]) => b > a);

  const minute = Math.floor(now / 60_000) * 60_000;
  const columns = useMemo<GridColumn[]>(
    () =>
      people.map((person) => {
        const isMe = person.id === me.id;
        const blocks: GridBlock[] = [];
        if (isMe) {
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
        } else {
          for (const [a, b] of busy.get(person.id) ?? []) {
            const at = clipToDay(a, b, day, tz);
            if (at) blocks.push({ key: `b:${a}`, ...at, past: b <= minute, content: <BusyBlock person={person} label={busyLabel(at.start, at.end, day === current.day ? current.minutes : null)} /> });
          }
        }
        return {
          key: person.id,
          blocks,
          working: minutes(workingSpans(person, from, to)),
          now: day === current.day,
          header: <PersonHeader person={person} isMe={isMe} />,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, mine, busy, day, tz, from, to, current.day, me.id, minute],
  );

  // Everyone at work and nobody busy, from now on, in quarter hours.
  const freeBands = useMemo(() => {
    if (people.length < 2 || (others.length > 0 && !availability.data)) return [];
    let free: Span[] = [[Math.max(from, Math.ceil(now / QUARTER) * QUARTER), to]];
    for (const person of people) free = intersectSpans(free, subtractSpans(workingSpans(person, from, to), busy.get(person.id) ?? []));
    return free.filter(([a, b]) => b - a >= QUARTER);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, busy, from, to, Math.ceil(now / QUARTER), availability.data]);
  const bands = useMemo(
    () => {
      const list = minutes(freeBands).map(([start, end]) => ({ start, end, label: undefined as string | undefined }));
      // Say what the tint means once, on the first band with room for a line of text.
      const roomy = list.find((b) => b.end - b.start >= 30);
      if (roomy) roomy.label = "Everyone is free · drag to request a meeting";
      return list;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [freeBands],
  );

  // Meetings still looking for a slot that could land on this day sit above my own column.
  const allDay = useMemo<AllDayItem[]>(
    () =>
      mine.searching
        .filter((m) => Date.parse(m.window_start!) < to && Date.parse(m.window_end!) > from)
        .map((m) => ({ key: m.id, from: 0, to: 0, content: <CollectingChip meeting={m} /> })),
    [mine.searching, from, to],
  );

  const [selection, setSelection] = useState<GridSelection | null>(null);
  const request = (start: number, end: number) => {
    setSelection({ column: me.id, start, end });
    onRequest({ start: atZone(day, start, tz).getTime(), end: atZone(day, end, tz).getTime(), participantIds: people.map((u) => u.id) });
  };

  return (
    <TimeGrid
      columns={columns}
      allDay={allDay}
      bands={bands}
      nowMinutes={day === current.day ? current.minutes : null}
      select="band"
      draft={requesting ? selection : null}
      onSelect={(s, how) => {
        if (how === "drag") return request(s.start, s.end);
        // A click inside a free band takes the whole band.
        const band = bands.find((b) => s.start + 15 >= b.start && s.start < b.end);
        if (band) request(band.start, band.end);
      }}
      renderDraft={(s) => (
        <div data-block="draft" className="flex h-full w-full items-start justify-center rounded-md border border-brand bg-brand/15 text-xs">
          <span className="mt-0.5 rounded-sm bg-brand px-1.5 font-mono font-medium text-brand-foreground">
            {toHHMM(s.start)}–{toHHMM(s.end)}
          </span>
        </div>
      )}
      minColumnWidth={168}
      corner={<span className="font-mono text-xs text-muted-foreground">{offsetLabel(tz, from + 12 * 3_600_000)}</span>}
    />
  );
}

function PersonHeader({ person, isMe }: { person: User; isMe: boolean }) {
  return (
    <div className="flex items-center gap-2 px-2 py-2">
      <UserAvatar user={person} size={28} />
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-13 font-medium">{isMe ? "You" : person.name}</span>
          {!isMe && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex shrink-0 text-muted-foreground" role="img" aria-label="Private calendar">
                  <Lock className="size-3" strokeWidth={1.75} aria-hidden />
                </span>
              </TooltipTrigger>
              <TooltipContent>Only {firstName(person)}’s PA can see the details</TooltipContent>
            </Tooltip>
          )}
        </div>
        <div className="truncate text-xs text-muted-foreground">
          <span className="font-mono tabular-nums">{formatHours(person.work_start, person.work_end)}</span> {zoneLabel(person.timezone)}
        </div>
      </div>
    </div>
  );
}

/** Where "Busy" goes in a block: at the top, unless the now-line is crossing the top, then at the bottom, or nowhere if the block is too short for either. */
function busyLabel(start: number, end: number, now: number | null): "top" | "bottom" | false {
  if (end - start <= 20) return false;
  const crossed = now != null && now >= start - 4 && now <= start + 26;
  if (!crossed) return "top";
  return end - now! > 30 ? "bottom" : false;
}
