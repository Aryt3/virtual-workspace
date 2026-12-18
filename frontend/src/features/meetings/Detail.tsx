import { CalendarClock, Lock } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { firstName, useInbox, useUsers } from "@/api/hooks";
import type { Channel, Meeting, User } from "@/api/types";
import {
  dayKey, DecisionActions, Digits, formatDate, formatDateTime, formatRange, formatTime, getTimeZone,
  StatusBadge, UserAvatarGroup, zoneLabel,
} from "@/components/app";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { roomFacts, roomRows, transcriptRows, waitingOn } from "./model";
import { Room, useRoom } from "./Room";
import { slotOf, type Group } from "./schedule";
import { Steps } from "./Steps";
import { RangeChip, Timeline, TimelineRow, WaitingRow } from "./timeline";
import { WhoKnowsWhat } from "./WhoKnowsWhat";

const people = (ids: string[], users: User[]) => ids.map((id) => users.find((u) => u.id === id)).filter((u): u is User => !!u);

function names(users: User[]): string {
  const n = users.map((u) => `${firstName(u)}’s PA`);
  return n.length <= 1 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

/** " between Mon 21 Dec and Wed 23 Dec", or " on Sat 19 Dec" when the window is one day. */
function windowText(start: string, end: string): string {
  const from = formatDate(start);
  const to = formatDate(new Date(Date.parse(end) - 1)); // a window ends at midnight, which belongs to the day before
  return from === to ? ` on ${from}` : ` between ${from} and ${to}`;
}

interface DetailProps {
  back: ReactNode;
  title: string;
  caption: ReactNode;
  people: User[];
  room: boolean;
  status?: ReactNode;
  progress?: ReactNode;
  decisions?: ReactNode;
  privacy: ReactNode;
  children: ReactNode;
}

/** Keep the conversation readable; move the privacy panel into a sheet when it would crowd the transcript. */
function Detail({ back, title, caption, people, room, status, progress, decisions, privacy, children }: DetailProps) {
  const tools = (
    <div className="ml-auto flex shrink-0 items-center gap-3">
      <UserAvatarGroup users={people} size={back ? 24 : 28} max={back ? 3 : 5} />
      <Sheet>
        <SheetTrigger asChild>
          <Button variant="outline" size="sm" aria-label="Privacy: Who knows what" className="@[48rem]/detail:hidden">
            <Lock strokeWidth={1.5} aria-hidden />
            Privacy
          </Button>
        </SheetTrigger>
        <SheetContent aria-describedby={undefined} className="w-full overflow-y-auto bg-subtle p-4">
          <SheetTitle className="sr-only">Who knows what</SheetTitle>
          {privacy}
        </SheetContent>
      </Sheet>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto wrap-anywhere">
      {back && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b py-2 pr-4 pl-2">{back}{tools}</div>}
      <div className="max-h-[50dvh] shrink-0 overflow-y-auto border-b [@media(max-height:32rem)]:max-h-[40dvh]">
        <header className="grid grid-cols-1 gap-3 px-4 py-3 @lg/detail:px-6 @lg/detail:py-4 [@media(max-height:32rem)]:gap-1 [@media(max-height:32rem)]:py-2!">
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="type-page">{title}</h1>
                {status}
              </div>
              {caption && <p className="type-small mt-1 text-muted-foreground [@media(max-height:32rem)]:sr-only">{caption}</p>}
            </div>
            {!back && tools}
          </div>
          {progress}
        </header>
        {decisions}
      </div>
      <div className={cn("grid flex-1 grid-cols-1 grid-rows-1 @[48rem]/detail:grid-cols-[minmax(0,1fr)_clamp(18rem,34%,22rem)]", room ? "min-h-48" : "min-h-28")}>
        <section aria-label={room ? "Room" : "Transcript"} className="min-h-0 min-w-0">
          {children}
        </section>
        <aside className="hidden min-h-0 overflow-y-auto border-l bg-subtle p-4 @[48rem]/detail:block">
          {privacy}
        </aside>
      </div>
    </div>
  );
}

/** One meeting: where it stands, what was said, and who learned what. */
export function MeetingDetail({ meeting: m, group, back }: { meeting: Meeting; group: Group; back: ReactNode }) {
  const me = useMe();
  const users = useUsers().data ?? [];
  const inbox = useInbox(me.id).data ?? [];
  const mine = inbox.filter((d) => d.kind === "meeting_confirm" && d.context.meeting_id === m.id);
  const who = people(m.participant_ids, users);
  const organizer = users.find((u) => u.id === m.organizer_id);
  const room = m.mode === "channel" && !!m.channel_id;
  const slot = slotOf(m);
  const active = m.status === "collecting" || m.status === "confirming";
  const proposed = m.status === "confirming"
    ? slot ? { label: formatRange(slot.start, slot.end) } : transcriptRows(m, users).findLast((r) => r.kind === "proposal")?.slot
    : null;

  return (
    <Detail
      back={back}
      title={m.title}
      room={room}
      people={who}
      caption={
        <>
          {room ? "Room" : "Brokered"} · {organizer?.id === me.id ? "You" : firstName(organizer)} requested {m.duration_minutes ? `${m.duration_minutes} min` : "a meeting"}
          {active && m.window_start && m.window_end ? windowText(m.window_start, m.window_end) : ""}
        </>
      }
      status={m.status === "scheduled" ? null : <StatusBadge status={m.status} className={active ? "@md/detail:hidden [@media(max-height:32rem)]:inline-flex!" : undefined} />}
      progress={
        <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", active && "[@media(max-height:32rem)]:hidden")}>
          {active && <div className="hidden @md/detail:block"><Steps meeting={m} needsMe={mine.length > 0} /></div>}
          {m.status === "scheduled" ? (
            <span className="type-title flex flex-wrap items-center gap-2">
              <CalendarClock className="size-4 text-foreground-secondary" strokeWidth={1.5} aria-hidden />
              {group === "Past" ? "Slot ended" : group}
              {slot && (
                <time dateTime={m.slot_start!} className="type-small text-foreground-secondary">
                  <Digits>{`${formatDateTime(slot.start)}–${dayKey(slot.start) === dayKey(slot.end) ? formatTime(slot.end) : formatDateTime(slot.end)}`}</Digits> · {zoneLabel(getTimeZone())}
                </time>
              )}
            </span>
          ) : proposed ? (
            <span className="type-small flex flex-wrap items-center gap-2 text-foreground-secondary">
              Proposed <RangeChip range={proposed} tone="proposed" />
            </span>
          ) : m.status === "failed" ? (
            <span className="type-small text-muted-foreground">No time was booked.</span>
          ) : (
            <span className="type-small text-muted-foreground">No slot yet</span>
          )}
        </div>
      }
      decisions={mine.map((d) => (
        <section key={d.id} aria-label="Waiting on you" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-status-attention-border bg-status-attention-subtle px-4 py-3 @lg/detail:px-6 [@media(max-height:32rem)]:py-2">
          <p className="type-title flex-grow basis-52 text-status-attention-text">{d.question}</p>
          <DecisionActions decision={d} size="default" />
        </section>
      ))}
      privacy={<WhoKnowsWhat meeting={m} people={who} room={room} askedMe={mine.length > 0 ? me.id : undefined} />}
    >
      {room ? <Room channelId={m.channel_id!} meetings={[m]} /> : <Transcript meeting={m} users={users} needsMe={mine.length > 0} />}
    </Detail>
  );
}

function Transcript({ meeting: m, users, needsMe }: { meeting: Meeting; users: User[]; needsMe: boolean }) {
  const me = useMe();
  const rows = transcriptRows(m, users);
  const pending = waitingOn(m, users);
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const live = m.status === "collecting" || m.status === "confirming";
  useLayoutEffect(() => {
    const el = scroll.current!;
    if (live && following.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, live]);
  return (
    <div
      ref={scroll}
      onScroll={({ currentTarget: el }) => { following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}
      className="h-full overflow-y-auto px-4 py-3 @lg/detail:px-6"
    >
      <Timeline>
        {rows.map((r) => (
          <TimelineRow key={r.key} row={r} meId={me.id} />
        ))}
        {live && rows.length === 0 && <WaitingRow>The manager is starting.</WaitingRow>}
        {!live && !rows.length && <li className="type-small text-muted-foreground">No transcript available.</li>}
        {live && pending.length > 0 && (
          <WaitingRow needsMe={needsMe}>
            {needsMe && pending.some((u) => u.id === me.id)
              ? "Your PA is waiting for your answer."
              : `Waiting for ${names(pending)}.`}
          </WaitingRow>
        )}
      </Timeline>
    </div>
  );
}

/** A free-standing room: no meeting behind it, so no steps, just the chat and who is in it. */
export function RoomDetail({ channel: c, meetings, back }: { channel: Channel; meetings: Meeting[]; back: ReactNode }) {
  const users = useUsers().data ?? [];
  const who = people(c.participant_ids, users);
  // The page keeps the open room's messages current; the list copy of a room carries none.
  const messages = useRoom(c.id).data ?? c;
  const known = roomFacts(roomRows(messages, meetings, users), who);
  return (
    <Detail
      back={back}
      title={c.title}
      caption={c.topic}
      room
      status={<StatusBadge status={c.status} />}
      people={who}
      privacy={<WhoKnowsWhat people={who} room known={known} />}
    >
      <Room channelId={c.id} meetings={meetings} />
    </Detail>
  );
}
