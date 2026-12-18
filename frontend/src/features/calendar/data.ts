import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import type { CalendarEvent, Decision, ID, Meeting, User } from "@/api/types";
import { useLive } from "@/live/useLive";
import { addDays, atZone, zoned, type Day } from "./zone";

/** [start, end) of a civil day in a zone, as instants. A day is 23 or 25 hours long when the clocks change. */
export function dayBounds(day: Day, tz: string): [number, number] {
  return [atZone(day, 0, tz).getTime(), atZone(addDays(day, 1), 0, tz).getTime()];
}

/** The part of [start, end) that falls on `day`, in minutes since that day's midnight. Null when none does. */
export function clipToDay(start: string | number, end: string | number, day: Day, tz: string): { start: number; end: number } | null {
  const [a, b] = [typeof start === "number" ? start : Date.parse(start), typeof end === "number" ? end : Date.parse(end)];
  const [from, to] = dayBounds(day, tz);
  if (b <= from || a >= to || b <= a) return null;
  return { start: a <= from ? 0 : zoned(a, tz).minutes, end: b >= to ? 1440 : zoned(b, tz).minutes };
}

/** My own events for `days` days from `first`, in full detail. Stays on screen while the next range loads. */
export function useMyEvents(me: User, first: Day, days: number) {
  const start = atZone(first, 0, me.timezone).toISOString();
  const end = atZone(addDays(first, days), 0, me.timezone).toISOString();
  return useQuery({
    queryKey: keys.calendar(me.id, start, end),
    queryFn: () => api.calendar(me.id, start, end),
    placeholderData: keepPreviousData,
  });
}

/** Put a new event of mine into every cached range it falls in. */
export function useAddEvent(userId: ID) {
  const qc = useQueryClient();
  return useCallback(
    (event: CalendarEvent) => {
      for (const [key, list] of qc.getQueriesData<CalendarEvent[]>({ queryKey: ["calendar", userId] })) {
        const [, , start, end] = key as ReturnType<typeof keys.calendar>;
        if (!list || event.end <= start || event.start >= end || list.some((e) => e.id === event.id)) continue;
        qc.setQueryData<CalendarEvent[]>(key, [...list, event].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)));
      }
    },
    [qc, userId],
  );
}

/** Keep every cached range of my calendar in step after an event of mine was edited or deleted. */
export function useEventCache(userId: ID) {
  const qc = useQueryClient();
  const add = useAddEvent(userId);
  const remove = useCallback(
    (eventId: ID) => {
      qc.setQueriesData<CalendarEvent[]>({ queryKey: ["calendar", userId] }, (list) => list?.filter((e) => e.id !== eventId));
      // My busy time in the team view changed with it.
      void qc.invalidateQueries({ queryKey: ["availability"] });
    },
    [qc, userId],
  );
  const replace = useCallback(
    (event: CalendarEvent) => {
      remove(event.id);
      add(event);
    },
    [remove, add],
  );
  return { replace, remove };
}

/** Every meeting I take part in, kept current by `meeting.updated`. */
export function useMyMeetings(me: User) {
  const qc = useQueryClient();
  const key = keys.meetings(undefined);
  const query = useQuery({ queryKey: key, queryFn: () => api.meetings() });
  const apply = useCallback(
    (m: Meeting) => qc.setQueryData<Meeting[]>(key, (l) => (l ? [m, ...l.filter((x) => x.id !== m.id)] : l)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc],
  );
  useLive([`user:${me.id}`], (e) => {
    if (e.type !== "meeting.updated") return;
    apply(e.data);
    // A booked meeting is now in every participant's calendar: their busy time changed.
    if (e.data.status === "scheduled") qc.invalidateQueries({ queryKey: ["availability"] });
  });
  const mine = useMemo(() => (query.data ?? []).filter((m) => m.participant_ids.includes(me.id)), [query.data, me.id]);
  return { meetings: mine, apply, isLoading: query.isLoading };
}

/** A proposed slot that is not booked yet, with the question to answer when it is waiting on me. */
export interface Hold {
  meeting: Meeting;
  start: string;
  end: string;
  decision: Decision | null;
}

/**
 * What is on my calendar, sorted into its looks.
 * - A scheduled meeting is also written into the calendar as an event; that copy is dropped so the meeting is
 *   drawn once, as a meeting.
 * - While a meeting is being confirmed its proposed slot is not on the meeting itself; it reaches me inside
 *   the `meeting_confirm` question my PA asks. Without that question the meeting has no place on the grid
 *   yet and stays a chip, like one that is still collecting.
 */
export function splitMine(events: CalendarEvent[], meetings: Meeting[], decisions: Decision[]) {
  const scheduled = meetings.filter((m) => m.status === "scheduled" && m.slot_start && m.slot_end);
  const holds: Hold[] = [];
  const searching: Meeting[] = [];
  for (const m of meetings) {
    if (m.status !== "collecting" && m.status !== "confirming") continue;
    const decision = decisions.find((d) => d.kind === "meeting_confirm" && d.status === "pending" && d.context.meeting_id === m.id) ?? null;
    const [start, end] = [decision?.context.slot_start ?? m.slot_start, decision?.context.slot_end ?? m.slot_end];
    if (typeof start === "string" && typeof end === "string") holds.push({ meeting: m, start, end, decision });
    else if (m.window_start && m.window_end) searching.push(m);
  }
  const drawn = new Set([...scheduled, ...holds.map((h) => h.meeting)].map((m) => m.id));
  return { events: events.filter((e) => !e.meeting_id || !drawn.has(e.meeting_id)), scheduled, holds, searching };
}
