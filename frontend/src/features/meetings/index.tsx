import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, MessagesSquare, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "@/api/client";
import { keys, useInbox, useUserMap } from "@/api/hooks";
import type { Channel, ID, Meeting } from "@/api/types";
import { EmptyState, formatRange, PageActions, StatusBadge, UserAvatarGroup } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLive } from "@/live/useLive";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";
import { MeetingDetail, RoomDetail } from "./Detail";
import { NewRoomDialog } from "./NewRoomDialog";
import { RequestMeetingDialog } from "./RequestMeetingDialog";
import { addMessage, useRoom } from "./Room";

type Item = { kind: "meeting"; id: ID; at: string; meeting: Meeting } | { kind: "room"; id: ID; at: string; room: Channel };

/**
 * Meetings and PA rooms: one list, the selected one on the right. The selection lives in the URL
 * (`?meeting=<id>` or `?room=<id>`), so links from the inbox, toasts and the PA chat land on the right one.
 */
export function MeetingsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { project } = useCurrentProject();
  const pid = project?.id;
  const users = useUserMap();
  const inbox = useInbox(me.id).data ?? [];
  const meetings = useQuery({ queryKey: keys.meetings(pid), queryFn: () => api.meetings(pid) });
  const channels = useQuery({ queryKey: keys.channels(me.id), queryFn: () => api.channels({ user_id: me.id }) });
  const [params, setParams] = useSearchParams();
  const [requesting, setRequesting] = useState(false);
  const [opening, setOpening] = useState(false);

  // The shell's stream carries every event, so each one is checked against what this page shows.
  useLive([`user:${me.id}`, pid && `project:${pid}`], (e) => {
    if (e.type === "meeting.updated") {
      const m = e.data;
      qc.setQueryData<Meeting>(["meeting", m.id], m);
      if (pid && m.project_id !== pid) return;
      qc.setQueryData<Meeting[]>(keys.meetings(pid), (l) => (l ? (l.some((x) => x.id === m.id) ? l.map((x) => (x.id === m.id ? m : x)) : [m, ...l]) : l));
    }
    if (e.type === "channel.updated") {
      const c = e.data;
      if (c.participant_ids.includes(me.id))
        qc.setQueryData<Channel[]>(keys.channels(me.id), (l) => (l ? (l.some((x) => x.id === c.id) ? l.map((x) => (x.id === c.id ? { ...x, ...c } : x)) : [c, ...l]) : l));
      qc.setQueryData<Channel>(keys.channel(c.id), (old) => (old ? { ...old, ...c, messages: old.messages } : old));
    }
    if (e.type === "channel.message") addMessage(qc, e.data.channel_id, e.data);
  });

  const list = meetings.data ?? [];
  // A room opened for one meeting is that meeting's detail; only free-standing rooms are rows of their own.
  const rooms = (channels.data ?? []).filter((c) => !c.meeting_id);
  const items: Item[] = [
    ...list.map((m): Item => ({ kind: "meeting", id: m.id, at: m.created_at ?? "", meeting: m })),
    ...rooms.map((c): Item => ({ kind: "room", id: c.id, at: c.created_at ?? "", room: c })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const meetingId = params.get("meeting");
  const roomId = params.get("room");
  const selected = items.find((i) => (meetingId ? i.kind === "meeting" && i.id === meetingId : roomId ? i.kind === "room" && i.id === roomId : false)) ?? null;
  // A link to a meeting of another project, or to a room I am not in: load just that one.
  const linkedMeeting = useQuery({ queryKey: ["meeting", meetingId], queryFn: () => api.meeting(meetingId!), enabled: !!meetingId && !selected && !meetings.isLoading, retry: false });
  const linkedRoom = useRoom(roomId && !selected && !channels.isLoading ? roomId : null);
  const linked = !!(meetingId || roomId) && !selected;
  const current: Item | null =
    selected ??
    (linkedMeeting.data ? { kind: "meeting", id: linkedMeeting.data.id, at: "", meeting: linkedMeeting.data } : null) ??
    (linkedRoom.data ? { kind: "room", id: linkedRoom.data.id, at: "", room: linkedRoom.data } : null) ??
    (linked && (linkedMeeting.isLoading || linkedRoom.isLoading) ? null : (items[0] ?? null));
  const select = (i: Item) => setParams(i.kind === "meeting" ? { meeting: i.id } : { room: i.id }, { replace: true });

  const needsMe = new Set(inbox.filter((d) => d.kind === "meeting_confirm").map((d) => d.context.meeting_id));
  const loading = meetings.isLoading || channels.isLoading;
  const actions = (
    <PageActions>
      <Button variant="outline" onClick={() => setOpening(true)}>
        <Plus strokeWidth={1.5} />
        New room
      </Button>
      <Button onClick={() => setRequesting(true)}>Request a meeting</Button>
    </PageActions>
  );
  const dialogs = (
    <>
      <RequestMeetingDialog open={requesting} onOpenChange={setRequesting} />
      <NewRoomDialog open={opening} onOpenChange={setOpening} />
    </>
  );

  if (meetings.isError && !meetings.data)
    return (
      <>
        {actions}
        <EmptyState icon={CalendarClock} title="Could not load meetings" description="Check your connection and try again." />
        {dialogs}
      </>
    );
  if (!loading && items.length === 0 && !current)
    return (
      <>
        {actions}
        <EmptyState
          icon={CalendarClock}
          title="No meetings yet"
          description="Request one and watch each person’s PA offer free time, never what is in the calendar."
          action={<Button onClick={() => setRequesting(true)}>Request a meeting</Button>}
        />
        {dialogs}
      </>
    );

  return (
    <div className="grid h-full grid-cols-[22rem_minmax(0,1fr)]">
      {actions}
      <section aria-label="Meetings and rooms" className="flex min-h-0 flex-col border-r">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <h1 className="type-section">Meetings</h1>
          <span className="type-meta text-muted-foreground tabular-nums">{items.length}</span>
        </header>
        {loading ? (
          <div className="grid gap-2 p-4" aria-busy>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : (
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {items.map((i) => {
              const on = current?.kind === i.kind && current.id === i.id;
              const ids = i.kind === "meeting" ? i.meeting.participant_ids : i.room.participant_ids;
              const title = i.kind === "meeting" ? i.meeting.title : i.room.title;
              const waiting = i.kind === "meeting" && needsMe.has(i.id);
              return (
                <li key={`${i.kind}:${i.id}`}>
                  <button
                    type="button"
                    onClick={() => select(i)}
                    aria-current={on}
                    className={cn(
                      "grid w-full grid-cols-[minmax(0,1fr)] gap-1.5 border-b border-l-2 py-2.5 pr-4 pl-3.5 text-left outline-none transition-colors hover:bg-accent focus-visible:bg-accent",
                      on ? "bg-accent" : "bg-background",
                      waiting ? "border-l-status-attention" : "border-l-transparent",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {waiting && <span className="size-2 shrink-0 rounded-full bg-status-attention" role="img" aria-label="Needs you" />}
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
                      <StatusBadge status={i.kind === "meeting" ? i.meeting.status : i.room.status} />
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      {i.kind === "meeting" ? (
                        <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", i.meeting.status === "scheduled" ? "text-foreground-secondary" : "text-muted-foreground")}>
                          {i.meeting.slot_start ? formatRange(i.meeting.slot_start, i.meeting.slot_end) : i.meeting.status === "failed" ? "Not scheduled" : "No time yet"}
                        </span>
                      ) : (
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{i.room.topic || "Open room"}</span>
                      )}
                      <UserAvatarGroup users={ids.map((id) => users.get(id))} size={20} max={3} />
                      <span className="type-meta shrink-0 rounded-md border px-1.5 py-0.5 text-foreground-secondary">{i.kind === "room" || i.meeting.mode === "channel" ? "Room" : "Brokered"}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Detail" className="min-h-0 min-w-0">
        {current?.kind === "meeting" ? (
          <MeetingDetail key={current.id} meeting={current.meeting} />
        ) : current?.kind === "room" ? (
          <RoomDetail key={current.id} channel={current.room} meetings={list.filter((m) => m.channel_id === current.id)} />
        ) : loading || linkedMeeting.isLoading || linkedRoom.isLoading ? (
          <div className="grid gap-3 p-6" aria-busy>
            <Skeleton className="h-7 w-72" />
            <Skeleton className="h-5 w-96" />
          </div>
        ) : (
          <EmptyState icon={MessagesSquare} title="Pick a meeting" description="Its transcript and who learned what show here." />
        )}
      </section>
      {dialogs}
    </div>
  );
}
