import { useEffect, useRef } from "react";
import { firstName, useInbox, useUsers } from "@/api/hooks";
import type { Channel, Meeting, User } from "@/api/types";
import { DecisionActions, formatDate, formatRange, StatusBadge, UserAvatarGroup } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { useMe } from "@/session";
import { roomFacts, roomRows, transcriptRows, waitingOn } from "./model";
import { Room, useRoom } from "./Room";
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

/** One meeting: where it stands, what was said, and who learned what. */
export function MeetingDetail({ meeting: m }: { meeting: Meeting }) {
  const me = useMe();
  const users = useUsers().data ?? [];
  const inbox = useInbox(me.id).data ?? [];
  const mine = inbox.filter((d) => d.kind === "meeting_confirm" && d.context.meeting_id === m.id);
  const who = people(m.participant_ids, users);
  const organizer = users.find((u) => u.id === m.organizer_id);
  const room = m.mode === "channel" && !!m.channel_id;
  const rows = transcriptRows(m, users);
  const proposed = [...rows].reverse().find((r) => r.kind === "proposal")?.slot;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="grid shrink-0 gap-3 border-b px-6 py-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="type-page truncate">{m.title}</h1>
              <Badge variant="outline" className="rounded-md">
                {room ? "Room" : "Brokered"}
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-13 text-muted-foreground">
              {organizer ? (organizer.id === me.id ? "You" : firstName(organizer)) : "Someone"} asked for {m.duration_minutes ? `${m.duration_minutes} min` : "a meeting"}
              {m.window_start && m.window_end ? windowText(m.window_start, m.window_end) : ""}
            </p>
          </div>
          <UserAvatarGroup users={who} size={28} max={5} className="shrink-0" />
        </div>
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <Steps meeting={m} needsMe={mine.length > 0} />
          {m.status === "scheduled" && m.slot_start ? (
            <RangeChip range={{ label: formatRange(m.slot_start, m.slot_end) }} tone="booked" />
          ) : m.status === "confirming" && (m.slot_start || proposed) ? (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              Proposed
              <RangeChip range={m.slot_start ? { label: formatRange(m.slot_start, m.slot_end) } : proposed!} tone="proposed" />
            </span>
          ) : m.status === "failed" ? (
            <span className="text-13 text-muted-foreground">Nothing was added to a calendar</span>
          ) : (
            <span className="text-13 text-muted-foreground">No time yet</span>
          )}
        </div>
      </header>

      {mine.map((d) => (
        <section key={d.id} aria-label="Waiting on you" className="flex shrink-0 items-start gap-3 border-b border-l-2 border-l-status-attention py-3 pr-6 pl-[22px]">
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-status-attention" aria-hidden />
          <div className="grid min-w-0 flex-1 gap-2">
            <p className="type-title">{d.question}</p>
            <DecisionActions decision={d} size="default" />
          </div>
        </section>
      ))}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(19rem,1fr)]">
        <section aria-label={room ? "Room" : "Transcript"} className="min-h-0 min-w-0">
          {room ? <Room channelId={m.channel_id!} meetings={[m]} /> : <Transcript meeting={m} users={users} needsMe={mine.length > 0} />}
        </section>
        <aside className="min-h-0 overflow-y-auto border-l bg-subtle p-4">
          <WhoKnowsWhat meeting={m} people={who} room={room} askedMe={mine.length > 0 ? me.id : undefined} />
        </aside>
      </div>
    </div>
  );
}

function Transcript({ meeting: m, users, needsMe }: { meeting: Meeting; users: User[]; needsMe: boolean }) {
  const me = useMe();
  const proposedYet = m.log.some((e) => e.kind === "proposal");
  const rows = transcriptRows(m, users);
  const pending = waitingOn(m, users);
  const end = useRef<HTMLDivElement>(null);
  const live = m.status === "collecting" || m.status === "confirming";
  useEffect(() => {
    if (live) end.current?.scrollIntoView({ block: "end" });
  }, [rows.length, live, m.id]);
  return (
    <div className="h-full overflow-y-auto px-6 py-3">
      <Timeline>
        {rows.map((r) => (
          <TimelineRow key={r.key} row={r} meId={me.id} />
        ))}
        {live && rows.length === 0 && <WaitingRow>The manager is starting.</WaitingRow>}
        {live && pending.length > 0 && (
          <WaitingRow>
            {needsMe && pending.some((u) => u.id === me.id)
              ? "Your PA is waiting for your answer."
              : `Waiting for ${names(pending)}${proposedYet ? `, which may be checking with ${pending.map((u) => firstName(u)).join(" and ")}` : ""}.`}
          </WaitingRow>
        )}
      </Timeline>
      <div ref={end} />
    </div>
  );
}

/** A free-standing room: no meeting behind it, so no steps, just the chat and who is in it. */
export function RoomDetail({ channel: c, meetings }: { channel: Channel; meetings: Meeting[] }) {
  const users = useUsers().data ?? [];
  const who = people(c.participant_ids, users);
  // The page keeps the open room's messages current; the list copy of a room carries none.
  const messages = useRoom(c.id).data ?? c;
  const known = roomFacts(roomRows(messages, meetings, users), who);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b px-6 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="type-page truncate">{c.title}</h1>
            <StatusBadge status={c.status} />
            <Badge variant="outline" className="rounded-md">
              Room
            </Badge>
          </div>
          {c.topic && <p className="mt-0.5 line-clamp-2 text-13 text-muted-foreground">{c.topic}</p>}
        </div>
        <UserAvatarGroup users={who} size={28} max={5} className="shrink-0" />
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(19rem,1fr)]">
        <section aria-label="Room" className="min-h-0 min-w-0">
          <Room channelId={c.id} meetings={meetings} />
        </section>
        <aside className="min-h-0 overflow-y-auto border-l bg-subtle p-4">
          <WhoKnowsWhat people={who} room known={known} />
        </aside>
      </div>
    </div>
  );
}
