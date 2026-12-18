import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "@/api/client";
import { firstName, keys, useInbox, useUsers } from "@/api/hooks";
import type { ID, Meeting, User } from "@/api/types";
import { formatHours, UserAvatar, zoneLabel } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BusyBlock, CollectingChip, EventBlock, HoldBlock, MeetingBlock } from "./blocks";
import { clipToDay, dayBounds, splitMine, useMyEvents } from "./data";
import { meetingWindow } from "./scheduling";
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
  meetingsReady: boolean;
  /** The band being turned into a request, kept on the grid while the dialog is open. */
  requesting: MeetingDraft | null;
  onRequest(draft: MeetingDraft): void;
}

/**
 * One day, a column per person, all on my clock. My column is my calendar; a colleague's shows when they are
 * busy and nothing else, because that is all the API returns. Where everyone is free and at work the grid is
 * tinted, and dragging there starts a meeting request.
 */
export function TeamDay({ me, day, now, meetings, meetingsReady, requesting, onRequest }: Props) {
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
    staleTime: 0,
  });
  const events = useMyEvents(me, day, 1);
  const inbox = useInbox(me.id);
  const mine = useMemo(() => splitMine(events.data ?? [], meetings, inbox.data ?? []), [events.data, meetings, inbox.data]);
  const current = zoned(now, tz);
  // A missing person, a failed request or a prior date must never be interpreted as an empty diary.
  const complete = availability.data && Date.parse(availability.data.start) === from && Date.parse(availability.data.end) === to
    && otherIds.every((id) => Array.isArray(availability.data.busy[id]));
  const sources = [users, events, inbox, ...(otherIds.length ? [availability] : [])];
  const failed = sources.some((q) => q.isError) || (availability.isSuccess && !complete);
  const ready = meetingsReady && complete && sources.every((q) => q.isSuccess && !q.isFetching && !q.isPlaceholderData);

  // Busy time per person as instants: mine from my own calendar, everyone else's from the busy-only route.
  const busy = useMemo(() => {
    const map = new Map<string, Span[]>();
    const own: Span[] = [
      ...mine.events.map((e): Span => [Date.parse(e.start), Date.parse(e.end)]),
      ...mine.scheduled.map((m): Span => [Date.parse(m.slot_start!), Date.parse(m.slot_end!)]),
      ...mine.holds.map((h): Span => [Date.parse(h.start), Date.parse(h.end)]),
    ];
    map.set(me.id, mergeSpans(own));
    if (complete) for (const u of others) map.set(u.id, mergeSpans(availability.data!.busy[u.id].map((b): Span => [Date.parse(b.start), Date.parse(b.end)])));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, complete, availability.data, otherIds.join(","), me.id]);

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
            if (at) blocks.push({ key: `b:${a}`, ...at, past: b <= minute, content: <BusyBlock person={person} start={at.start} end={at.end} /> });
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

  // Advertise only windows that still fit at least one real scheduler start.
  const bands = useMemo(() => {
    if (people.length < 2 || !ready) return [];
    let free: Span[] = [[Math.max(from, Math.ceil(now / QUARTER) * QUARTER), to]];
    for (const person of people) free = intersectSpans(free, subtractSpans(workingSpans(person, from, to), busy.get(person.id) ?? []));
    return minutes(free.filter(([a, b]) => meetingWindow(a, b, now).durations.length > 0))
      .map(([start, end]) => ({ start, end }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, ready, busy, from, to, now, tz]);

  // Meetings still looking for a slot that could land on this day sit above my own column.
  const allDay = useMemo<AllDayItem[]>(
    () =>
      mine.searching
        .filter((m) => Date.parse(m.window_start!) < to && Date.parse(m.window_end!) > from)
        .map((m) => ({ key: m.id, from: 0, to: 0, content: <CollectingChip meeting={m} /> })),
    [mine.searching, from, to],
  );

  const [selection, setSelection] = useState<GridSelection | null>(null);
  const request = ({ start, end }: GridSelection) => {
    if (!ready || !bands.some((b) => start >= b.start && end <= b.end && start < end)) return;
    setSelection({ column: me.id, start, end });
    onRequest({ start: atZone(day, start, tz).getTime(), end: atZone(day, end, tz).getTime(), participantIds: people.map((u) => u.id) });
  };

  return (
    <>
      {failed ? (
        <p role="alert" className="type-small flex items-center gap-2 border-t px-4 py-1 text-destructive">
          Couldn’t verify everyone’s availability.
          <Button variant="link" size="sm" onClick={() => sources.forEach((q) => q.refetch())}>Retry</Button>
        </p>
      ) : !bands.length && (
        <p role="status" className="type-small border-t bg-subtle px-4 py-1.5 text-foreground-secondary">
          {users.isSuccess && !others.length ? "No teammates to compare yet." : !ready ? "Checking availability…" : "No shared working time left on this day."}
        </p>
      )}
      <TimeGrid
        columns={columns}
        allDay={allDay}
        bands={bands}
        nowMinutes={day === current.day ? current.minutes : null}
        select="band"
        draft={requesting ? selection : null}
        onSelect={request}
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
    </>
  );
}

function PersonHeader({ person, isMe }: { person: User; isMe: boolean }) {
  return (
    <div className="@container/person px-2.5 py-2">
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5">
        <UserAvatar user={person} size={24} className="@3xs/person:row-span-2" />
        <div className="flex items-center gap-1.5">
          <span className="type-title truncate" title={person.name}>{isMe ? "You" : person.name}</span>
          {!isMe && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex shrink-0 text-muted-foreground" role="img" aria-label="Private calendar">
                  <Lock className="size-3" strokeWidth={1.75} aria-hidden />
                </span>
              </TooltipTrigger>
              <TooltipContent>You can see when {firstName(person)} is busy, not their event details.</TooltipContent>
            </Tooltip>
          )}
        </div>
        <div className="col-span-2 truncate text-xs text-muted-foreground @3xs/person:col-span-1" title={`${formatHours(person.work_start, person.work_end)} · ${person.timezone}`}>
          <span className="font-mono tabular-nums">{formatHours(person.work_start, person.work_end)}</span> {zoneLabel(person.timezone)}
        </div>
      </div>
    </div>
  );
}
