import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarClock, CalendarDays, CalendarPlus, CircleDashed, Clock3, History, MessagesSquare, Plus, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "@/api/client";
import { keys, useInbox, useUserMap } from "@/api/hooks";
import type { Channel, Meeting, User } from "@/api/types";
import {
  Digits, EmptyState, formatDateTime, formatRange, getTimeZone, NeedsYouBadge, PageActions, PageHeader,
  RequestMeetingDialog, StatusBadge, UserAvatarGroup, zoneLabel,
} from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLive } from "@/live/useLive";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";
import { MeetingDetail, RoomDetail } from "./Detail";
import { NewRoomDialog } from "./NewRoomDialog";
import { addMessage, useRoom } from "./Room";
import { agenda, groupOf, slotOf, type Group, type Item } from "./schedule";

const GROUP_ICON: Record<Group, LucideIcon> = {
  "In progress": Clock3,
  "Proposed holds": CalendarClock,
  Requests: CircleDashed,
  Upcoming: CalendarDays,
  Rooms: MessagesSquare,
  Past: History,
  "Not scheduled": CalendarClock,
  "Time unavailable": CalendarClock,
};

// Reclassify bookings at their actual boundaries, including when a background tab wakes.
function useMeetingClock(meetings: Meeting[] | undefined, linked?: Meeting) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      let next = Infinity;
      for (const m of [...(meetings ?? []), linked]) {
        if (m?.status !== "scheduled") continue;
        const slot = slotOf(m);
        if (slot && slot.end > time) next = Math.min(next, slot.start > time ? slot.start : slot.end);
      }
      if (isFinite(next)) timer = setTimeout(tick, Math.min(next - time, 3_600_000));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [meetings, linked]);
  return now;
}

const itemId = (item: Item) => item.kind === "meeting" ? item.meeting.id : item.room.id;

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
  const [compact, setCompact] = useState(true);
  const [reading, setReading] = useState<string>();
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  // The available page width changes independently of the viewport when the sidebar opens.
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const resize = () => setCompact(el.clientWidth < 720);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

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
  const meetingId = params.get("meeting");
  const roomId = meetingId ? null : params.get("room");
  const linked = !!(meetingId || roomId);
  const meeting = list.find((m) => m.id === meetingId);
  const room = channels.data?.find((c) => c.id === roomId && !c.meeting_id);
  // A link to a meeting of another project, or to a room I am not in: load just that one.
  const linkedMeeting = useQuery({ queryKey: ["meeting", meetingId], queryFn: () => api.meeting(meetingId!), enabled: !!meetingId && !meeting && !meetings.isLoading, retry: false });
  const linkedRoom = useRoom(roomId && !room && !channels.isLoading ? roomId : null);
  const now = useMeetingClock(meetings.data, linkedMeeting.data);
  const groups = agenda(list, channels.data ?? [], now);
  const items = groups.flatMap((group) => group.items);
  const needsMe = new Set(inbox.filter((d) => d.kind === "meeting_confirm").map((d) => d.context.meeting_id));
  const loading = meetings.isLoading || channels.isLoading;
  const requestedMeeting = meeting ?? linkedMeeting.data;
  const requestedRoom = room ?? linkedRoom.data;
  // Never show a different meeting under a missing or still-loading deep link.
  const current: Item | undefined = linked
    ? requestedMeeting ? { kind: "meeting", meeting: requestedMeeting } : requestedRoom ? { kind: "room", room: requestedRoom } : undefined
    : items.find((i) => itemId(i) === reading) ?? items.find((i) => i.kind === "meeting" && needsMe.has(i.meeting.id)) ?? items[0];
  const id = current && itemId(current);
  const showDetail = !compact || linked;
  const back = () => {
    setParams({}, { replace: true });
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>("button[aria-current=page]")?.focus());
  };
  const backButton = compact && (
    <Button variant="ghost" size="sm" onClick={back}>
      <ArrowLeft strokeWidth={1.5} aria-hidden />
      All meetings
    </Button>
  );
  useEffect(() => {
    if (showDetail && id && !loading) setReading(id);
  }, [id, loading, showDetail]);
  const actions = (
    <PageActions>
      <Button variant="outline" onClick={() => setOpening(true)} aria-label="New room" title="New room">
        <Plus strokeWidth={1.5} aria-hidden />
        <span className="max-sm:sr-only">New room</span>
      </Button>
      <Button onClick={() => setRequesting(true)} aria-label="Request a meeting">
        <CalendarPlus className="sm:hidden" strokeWidth={1.5} aria-hidden />
        <span className="max-sm:hidden">Request a meeting</span>
        <span className="sm:hidden">Request</span>
      </Button>
    </PageActions>
  );
  const dialogs = (
    <>
      <RequestMeetingDialog open={requesting} onOpenChange={setRequesting} />
      <NewRoomDialog open={opening} onOpenChange={setOpening} />
    </>
  );

  if (!loading && !linked && !items.length && !meetings.isError && !channels.isError)
    return (
      <>
        {actions}
        <EmptyState
          icon={CalendarClock}
          title="No meetings yet"
          description="Request a meeting to find a time or open a room to discuss a question."
          action={<Button onClick={() => setRequesting(true)}>Request a meeting</Button>}
        />
        {dialogs}
      </>
    );

  return (
    <div ref={measure} className="flex h-full min-w-0">
      {actions}
      <section aria-label="Meetings and rooms" className={cn("flex min-h-0 shrink-0 flex-col", compact ? (linked ? "hidden" : "w-full") : "w-[clamp(19rem,32%,22rem)] border-r")}>
        <PageHeader title="Meetings" className="h-14 shrink-0 border-b px-4">
          <span className="type-small text-muted-foreground" title={getTimeZone()}>{zoneLabel(getTimeZone())}</span>
        </PageHeader>
        {loading ? (
          <div className="grid gap-2 p-4" aria-busy>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : (
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
            {meetings.isError && (
              <Button variant="ghost" size="sm" className="m-2" onClick={() => meetings.refetch()}>Could not load meetings · Retry</Button>
            )}
            {channels.isError && (
              <Button variant="ghost" size="sm" className="m-2" onClick={() => channels.refetch()}>Could not load rooms · Retry</Button>
            )}
            {groups.map(({ group, items }) => {
              const Icon = GROUP_ICON[group];
              return (
                <section key={group} aria-label={group}>
                  <h2 className={cn("type-meta flex items-center gap-2 border-b bg-subtle px-4 py-2 text-foreground-secondary", group === "In progress" && "bg-brand-subtle text-brand")}>
                    <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
                    {group}
                    <span aria-hidden className="ml-auto text-muted-foreground tabular-nums">{items.length}</span>
                  </h2>
                  <ul>
                    {items.map((item) => (
                      <AgendaRow
                        key={itemId(item)}
                        item={item}
                        users={users}
                        selected={(showDetail || reading === id) && item.kind === current?.kind && itemId(item) === id}
                        waiting={item.kind === "meeting" && needsMe.has(item.meeting.id)}
                        onSelect={(keyboard) => {
                          setParams({ [item.kind]: itemId(item) }, { replace: true });
                          if (keyboard) requestAnimationFrame(() => detailRef.current?.focus());
                        }}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </section>

      {showDetail && (
        <section ref={detailRef} tabIndex={-1} aria-label="Detail" className="@container/detail flex min-h-0 min-w-0 flex-1 flex-col outline-none">
          {loading || linkedMeeting.isLoading || linkedRoom.isLoading ? (
            <div className="grid gap-3 p-6" aria-busy>
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="h-5 w-3/4" />
            </div>
          ) : current?.kind === "meeting" ? (
            <MeetingDetail key={id} meeting={current.meeting} group={groupOf(current.meeting, now)} back={backButton} />
          ) : current?.kind === "room" ? (
            <RoomDetail key={id} channel={current.room} meetings={list.filter((m) => m.channel_id === id)} back={backButton} />
          ) : (
            <EmptyState icon={MessagesSquare} title={linked ? `Could not open this ${roomId ? "room" : "meeting"}` : "Pick a meeting or room"} action={backButton} />
          )}
        </section>
      )}
      {dialogs}
    </div>
  );
}

interface AgendaRowProps {
  item: Item;
  users: Map<string, User>;
  selected: boolean;
  waiting: boolean;
  onSelect(keyboard: boolean): void;
}

function AgendaRow({ item, users, selected, waiting, onSelect }: AgendaRowProps) {
  const data = item.kind === "meeting" ? item.meeting : item.room;
  const slot = item.kind === "meeting" && item.meeting.status !== "failed" && slotOf(item.meeting);
  return (
    <li>
      <button
        type="button"
        onClick={(e) => onSelect(e.detail === 0)}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "grid w-full grid-cols-1 gap-1.5 border-b border-l-2 py-3 pr-4 pl-3.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected ? "border-l-brand bg-brand-subtle/70" : "border-l-transparent hover:bg-subtle",
        )}
      >
        <span className="flex items-start gap-2">
          <span className="type-title line-clamp-2 min-w-0 flex-1 wrap-anywhere">{data.title}</span>
          {waiting ? <NeedsYouBadge /> : data.status !== "scheduled" && <StatusBadge status={data.status} />}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {item.kind === "room" ? (
            <span className="min-w-0 flex-1 truncate">{item.room.topic || "Group discussion"}</span>
          ) : (
            <>
              <span className="min-w-0 flex-1 text-foreground-secondary">
                {slot ? (
                  <time dateTime={item.meeting.slot_start!} title={formatDateTime(slot.start)}>
                    <Digits>{formatRange(slot.start, slot.end)}</Digits>
                  </time>
                ) : data.status === "failed" ? "Not booked" : data.status === "scheduled" ? "Slot unavailable" : "No slot yet"}
              </span>
              <span>{item.meeting.mode === "channel" ? "Room" : "Brokered"}</span>
            </>
          )}
          <UserAvatarGroup users={data.participant_ids.map((uid) => users.get(uid))} size={20} max={3} />
        </span>
      </button>
    </li>
  );
}
