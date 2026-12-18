import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, request } from "@/api/client";
import { keys, useApplyTask } from "@/api/hooks";
import type { ID, ISODate, Meeting } from "@/api/types";
import { dayKey } from "@/components/app";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";

/** One entry of my own calendar (`GET /api/pa/calendar/{me}`; only the owner may read it). */
export interface CalendarEvent {
  id: ID;
  user_id: ID;
  title: string;
  start: ISODate;
  end: ISODate;
  attendees: string[];
  notes: string;
  source: string; // user | seed | meeting
  meeting_id: ID | null;
}

const DAY = 86_400_000;

export const homeKeys = {
  calendar: (uid: ID, day: string) => ["home", "calendar", uid, day] as const,
  meetings: (uid: ID) => ["home", "meetings", uid] as const,
};

/** The current time, refreshed every minute, so "now" and "today" stay true on a screen left open. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** My calendar from yesterday to a week ahead; the page picks today (in my time zone) and what comes next. */
export function useMyCalendar(userId: ID, now: number) {
  const today = dayKey(now);
  return useQuery({
    queryKey: homeKeys.calendar(userId, today),
    queryFn: () => {
      const start = new Date(now - DAY).toISOString();
      const end = new Date(now + 8 * DAY).toISOString();
      return request<CalendarEvent[]>("GET", `/api/pa/calendar/${userId}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    },
  });
}

/** Meetings I take part in, whatever the project. */
export function useMyMeetings(userId: ID) {
  return useQuery({
    queryKey: homeKeys.meetings(userId),
    queryFn: async () => (await request<Meeting[]>("GET", `/api/pa/meetings?user_id=${encodeURIComponent(userId)}`)).filter((m) => m.participant_ids.includes(userId)),
  });
}

export function useMemory(projectId: ID | undefined) {
  return useQuery({ queryKey: keys.memory(projectId ?? ""), queryFn: () => api.memory(projectId!), enabled: !!projectId });
}

/**
 * Home's own live updates. The shell already keeps the inbox, the runs and the people current; this adds what
 * only Home shows: task titles, the agents of each run, my meetings, my calendar and the manager's memory.
 */
export function useHomeLive(userId: ID, projectId: ID | undefined) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  useLive([`user:${userId}`, projectId && `project:${projectId}`], (e) => {
    if (e.type === "task.created" || e.type === "task.updated") {
      if (e.data.project_id === projectId) applyTask(e.data);
    }
    if (e.type === "task.deleted" && e.data.project_id === projectId) applyTask(e.data, true);
    if (e.type === "agent_node.upserted") applyNode(qc, e.data);
    if (e.type === "meeting.updated") {
      const m = e.data;
      qc.setQueryData<Meeting[]>(homeKeys.meetings(userId), (l) => {
        if (!l) return l;
        const rest = l.filter((x) => x.id !== m.id);
        return m.participant_ids.includes(userId) ? [...rest, m] : rest;
      });
      if (!m.participant_ids.includes(userId)) return;
      // A meeting that is now booked lands in my calendar, and the manager notes how it went.
      if (m.status === "scheduled") qc.invalidateQueries({ queryKey: ["home", "calendar", userId] });
      if ((m.status === "scheduled" || m.status === "failed") && m.project_id) qc.invalidateQueries({ queryKey: keys.memory(m.project_id) });
    }
    if (e.type === "channel.updated" && e.data.status === "resolved" && e.data.project_id) {
      qc.invalidateQueries({ queryKey: keys.memory(e.data.project_id) });
    }
  });
}
