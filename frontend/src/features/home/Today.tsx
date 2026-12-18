import { Link } from "react-router-dom";
import type { ISODate, Meeting, User } from "@/api/types";
import { Digits, dayKey, formatRange, formatTime, StatusBadge, UserAvatarGroup } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { CalendarEvent } from "./data";

interface Item {
  key: string;
  start: ISODate;
  end: ISODate;
  title: string;
  /** A hold is a slot the manager proposed that is not confirmed by everyone yet. */
  kind: "event" | "meeting" | "hold";
  meeting?: Meeting;
}

const LATER = 3;

/** My calendar and my meetings as one list of timed items, oldest first. */
function agenda(events: CalendarEvent[], meetings: Meeting[]): Item[] {
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const items: Item[] = events.map((e) => {
    const meeting = e.meeting_id ? byId.get(e.meeting_id) : undefined;
    return { key: `e:${e.id}`, start: e.start, end: e.end, title: e.title, kind: meeting ? "meeting" : "event", meeting };
  });
  const inCalendar = new Set(events.map((e) => e.meeting_id).filter(Boolean));
  for (const m of meetings) {
    if (!m.slot_start || !m.slot_end || inCalendar.has(m.id)) continue;
    if (m.status === "confirming") items.push({ key: `m:${m.id}`, start: m.slot_start, end: m.slot_end, title: m.title, kind: "hold", meeting: m });
    if (m.status === "scheduled") items.push({ key: `m:${m.id}`, start: m.slot_start, end: m.slot_end, title: m.title, kind: "meeting", meeting: m });
  }
  return items.sort((a, b) => a.start.localeCompare(b.start));
}

const isToday = (i: Item, now: number) => dayKey(i.start) === dayKey(now) || (Date.parse(i.start) <= now && Date.parse(i.end) > now);

/** The Today column's headline number: what is on my calendar today, holds included. */
export function todayCount(events: CalendarEvent[], meetings: Meeting[], now: number): number {
  return agenda(events, meetings).filter((i) => isToday(i, now)).length;
}

/** A compact agenda: today with a "now" line, then the next few days' holds and events, then meetings still looking for a time. */
export function Today({ events, meetings, now, loading, users }: { events: CalendarEvent[]; meetings: Meeting[]; now: number; loading: boolean; users: User[] }) {
  if (loading)
    return (
      <div className="rounded-lg border p-3" aria-busy>
        <div className="flex flex-col gap-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-4 w-full" />
          ))}
        </div>
      </div>
    );

  const items = agenda(events, meetings);
  const today = items.filter((i) => isToday(i, now));
  const upcoming = items.filter((i) => !isToday(i, now) && Date.parse(i.start) > now);
  // Later days: every hold (it is waiting on someone), and the next few events.
  const laterEvents = upcoming.filter((i) => i.kind !== "hold").slice(0, LATER);
  const later = upcoming.filter((i) => i.kind === "hold" || laterEvents.includes(i));
  const collecting = meetings.filter((m) => m.status === "collecting");
  const nowAt = today.findIndex((i) => Date.parse(i.end) > now); // first item not over yet

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border py-1">
        {today.length === 0 ? (
          <p className="type-small px-3 py-2 text-muted-foreground">Nothing on your calendar today.</p>
        ) : (
          <ul>
            {today.map((item, i) => (
              <li key={item.key}>
                {i === nowAt && Date.parse(item.start) > now && <NowLine now={now} />}
                <Row item={item} users={users} past={Date.parse(item.end) <= now} current={Date.parse(item.start) <= now && Date.parse(item.end) > now} />
              </li>
            ))}
            {nowAt === -1 && <NowLine now={now} />}
          </ul>
        )}
      </div>

      {(later.length > 0 || collecting.length > 0) && (
        <section aria-labelledby="later-h" className="rounded-lg border">
          <h3 id="later-h" className="flex h-9 items-center border-b px-3 text-13 font-medium">
            Coming up
          </h3>
          <ul className="py-1">
            {later.map((item) => (
              <li key={item.key}>
                <Row item={item} users={users} withDay />
              </li>
            ))}
            {collecting.map((m) => (
              <li key={m.id}>
                <Link to={`/meetings?meeting=${m.id}`} className="flex min-h-9 items-center gap-3 px-3 py-1.5 outline-none transition-colors hover:bg-accent focus-visible:bg-accent">
                  <span className="min-w-0 flex-1 truncate text-13">{m.title}</span>
                  <StatusBadge status="collecting" label="Finding a time" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The current time as a thin accent line, where it falls between today's items. */
function NowLine({ now }: { now: number }) {
  return (
    <div className="flex h-4 items-center gap-2 px-3" role="separator" aria-label={`Now, ${formatTime(now)}`}>
      <time className="font-mono text-xs font-medium text-brand">{formatTime(now)}</time>
      <span className="h-px flex-1 bg-brand" aria-hidden />
    </div>
  );
}

function Row({ item, users, past, current, withDay }: { item: Item; users: User[]; past?: boolean; current?: boolean; withDay?: boolean }) {
  const hold = item.kind === "hold";
  const people = item.meeting ? item.meeting.participant_ids.map((id) => users.find((u) => u.id === id)) : [];
  const time = (
    <time dateTime={item.start} className={cn("shrink-0 text-xs", !withDay && "w-22", current ? "font-medium text-brand" : "text-muted-foreground")}>
      <Digits>{withDay ? formatRange(item.start, item.end) : `${formatTime(item.start)}–${formatTime(item.end)}`}</Digits>
    </time>
  );
  // My events carry the accent bar, as on the calendar; a hold is amber because it waits on a person.
  const bar = <span className={cn("w-0.5 shrink-0 self-stretch rounded-full", !withDay && "my-0.5", hold ? "bg-status-attention" : past ? "bg-border-strong" : "bg-brand")} aria-hidden />;
  const title = <span className={cn("min-w-0 truncate text-13", !withDay && "flex-1", past ? "text-muted-foreground" : current ? "font-medium" : "")}>{item.title}</span>;
  const trailing = (
    <>
      {hold && <span className="type-meta inline-flex h-5 shrink-0 items-center rounded-md border border-dashed border-status-attention bg-hatch-attention px-1.5 text-status-attention-text">Hold</span>}
      {people.length > 0 && <UserAvatarGroup users={people} size={20} max={3} className={past ? "opacity-60" : undefined} />}
    </>
  );
  const body = withDay ? (
    <>
      {bar}
      <span className="grid min-w-0 flex-1">
        {title}
        {time}
      </span>
      {trailing}
    </>
  ) : (
    <>
      {time}
      {bar}
      {title}
      {trailing}
    </>
  );
  const cls = cn("flex items-center gap-3 px-3 py-1.5", withDay ? "min-h-12" : "min-h-9");
  if (item.meeting)
    return (
      <Link
        to={`/meetings?meeting=${item.meeting.id}`}
        title={hold ? "Hold · awaiting confirmation" : undefined}
        className={cn(cls, "outline-none transition-colors hover:bg-accent focus-visible:bg-accent")}
      >
        {body}
      </Link>
    );
  return <div className={cls}>{body}</div>;
}
