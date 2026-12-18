import { firstName } from "@/api/hooks";
import type { Channel, ChannelMessage, ISODate, Meeting, MeetingLogEntry, User } from "@/api/types";
import { formatRange } from "@/components/app";

/*
 * Turns what the backend recorded (a meeting's log, a room's messages) into rows for the timeline.
 * Free ranges and slots come from the typed `data` of a log entry when the backend sent it, and are parsed
 * out of the sentence otherwise (older meetings, free-standing rooms, sample data).
 */

export type Speaker =
  | { type: "manager" }
  | { type: "pa"; user: User | undefined }
  | { type: "human"; user: User | undefined };

/** A stretch of time shown as a chip. `label` is already formatted for the reader. */
export interface Range {
  label: string;
  /** Set when the range was read out of a sentence and is in the writer's zone, not the reader's. */
  zone?: string;
}

export interface Row {
  key: string;
  speaker: Speaker;
  /** request | availability | proposal | reply | confirm | note | summary | message */
  kind: string;
  text: string;
  at: ISODate;
  /** For the manager: who it was addressed to, e.g. "asked Mara's PA and Jonas's PA". */
  audience?: string;
  /** Free ranges (availability) or times mentioned in a plain message. */
  ranges?: Range[];
  /** Further ranges outside the owner's working hours. */
  outside?: number;
  /** The proposed or booked slot. */
  slot?: Range;
  /** Text around the chips: what comes before the first one and after the last. */
  lead?: string;
  tail?: string;
  /** A PA's answer to a proposal. */
  accepted?: boolean;
  decidedBy?: string;
  round?: number;
}

const isManager = (label: string) => /manager/i.test(label);
const toEveryone = (label: string) => /all pas/i.test(label);

/** Whose PA a label such as "Mara's PA" or "pa:u-mara" stands for. */
function paOwner(label: string, users: User[]): User | undefined {
  const raw = label.replace(/^pa[:_-]?/i, "").replace(/[’']s PA$/i, "").trim();
  const lower = raw.toLowerCase();
  return (
    users.find((u) => u.id === raw) ??
    users.find((u) => u.name.toLowerCase() === lower) ??
    users.find((u) => firstName(u).toLowerCase() === lower) ??
    users.find((u) => lower.includes(u.name.toLowerCase()))
  );
}

// ---- ranges written into sentences ----------------------------------------------------------

const DAY = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
// "Mon 11 Jan 15:00–15:45 GMT", "Tue 22 10:00 to 11:00", "Mon 11 Jan 23:30–Tue 00:30 CET"
const RANGE = new RegExp(`\\b(${DAY}) (\\d{1,2})(?: ${MONTH})? (\\d{2}:\\d{2})(?:–| to )((?:${DAY} )?\\d{2}:\\d{2})(?: ([A-Z]{2,5}\\b|[+-]\\d{2,4}))?`, "g");

interface Found {
  ranges: Range[];
  lead: string;
  tail: string;
}

function findRanges(text: string): Found | null {
  const hits = [...text.matchAll(RANGE)];
  if (hits.length === 0) return null;
  const first = hits[0]!;
  const last = hits[hits.length - 1]!;
  return {
    ranges: hits.map((h) => ({ label: `${h[1]} ${h[2]} · ${h[3]}–${h[4]}`, zone: h[5] })),
    lead: text.slice(0, first.index).replace(/[:\s]+$/, "").trim(),
    tail: text
      .slice(last.index + last[0].length)
      .replace(/^[\s.;,]+/, "")
      .trim(),
  };
}

const span = (s: { start: ISODate; end: ISODate }): Range => ({ label: formatRange(s.start, s.end) });

// ---- one log entry -> one row ----------------------------------------------------------------

function fromEntry(e: MeetingLogEntry, users: User[], key: string): Row {
  const manager = isManager(e.from);
  const owner = manager ? undefined : ((e.data?.user_id && users.find((u) => u.id === e.data!.user_id)) || paOwner(e.from, users));
  const kind = e.kind ?? "message";
  const row: Row = { key, speaker: manager ? { type: "manager" } : { type: "pa", user: owner }, kind, text: e.text, at: e.at };
  const found = findRanges(e.text);

  if (kind === "availability" || (!e.kind && !manager && found)) {
    row.kind = "availability";
    if (e.data?.slots) {
      row.ranges = e.data.slots.filter((s) => s.preferred).map(span);
      row.outside = e.data.slots.length - row.ranges.length;
    } else if (found) {
      row.ranges = found.ranges;
      row.tail = found.tail.replace(/^\(\+\d+ more\)[\s.]*/, "");
    }
  } else if (kind === "proposal" || kind === "confirm") {
    row.round = Number(/^Proposal (\d+)/.exec(e.text)?.[1]) || undefined;
    const first = found?.ranges[0];
    row.slot = e.data?.slot ? span(e.data.slot) : first;
    // The sentence repeats the time; keep only what the manager added ("Earliest time that works for everyone.").
    if (kind === "proposal") row.tail = found ? found.tail : e.text.replace(/^Proposal \d+:\s*/, "");
  } else if (kind === "reply") {
    row.accepted = e.data?.accepted ?? /works for|confirmed/i.test(e.text);
    row.decidedBy = e.data?.decided_by;
  } else if (found && found.ranges.length > 1 && kind !== "summary" && kind !== "request") {
    Object.assign(row, found); // a list of times reads better as chips; a single time stays in its sentence
  }
  return row;
}

function people(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const VERB: Record<string, string> = { request: "asked", proposal: "proposed to", confirm: "told", note: "told" };

function audience(kind: string, recipients: User[], everyone: number): string {
  const verb = VERB[kind] ?? "to";
  const all = recipients.length === 0 || recipients.length === everyone;
  // The first request names every PA; after that "all 3 PAs" says the same in less.
  if (all && (kind !== "request" || recipients.length > 3 || recipients.length === 0)) return `${verb} all ${Math.max(recipients.length, everyone)} PAs`;
  return `${verb} ${people(recipients.map((u) => `${firstName(u)}’s PA`))}`;
}

/** The brokered transcript: one row per statement, a manager message to several PAs only once. */
export function transcriptRows(meeting: Meeting, users: User[]): Row[] {
  const participants = meeting.participant_ids.map((id) => users.find((u) => u.id === id)).filter((u): u is User => !!u);
  const rows: Row[] = [];
  let lastTo: User[] = [];
  meeting.log.forEach((e, i) => {
    const row = fromEntry(e, users, `${i}`);
    if (row.speaker.type === "manager" && row.kind !== "summary") {
      const prev = rows[rows.length - 1];
      const to = toEveryone(e.to) ? participants : [paOwner(e.to, users)].filter((u): u is User => !!u);
      // Older logs hold one copy per PA: fold them into the first.
      if (prev && prev.speaker.type === "manager" && prev.text === row.text && prev.kind === row.kind && !toEveryone(e.to)) {
        lastTo = [...lastTo, ...to];
        prev.audience = audience(prev.kind, lastTo, meeting.participant_ids.length);
        return;
      }
      lastTo = to;
      row.audience = audience(row.kind, to, meeting.participant_ids.length);
    }
    rows.push(row);
  });
  return rows;
}

/**
 * A room: its messages in order. In a room opened for a meeting, what the manager and the PAs say is also in
 * the meeting's log with its kind and typed data, so the same statement looks the same in both views.
 */
export function roomRows(channel: Channel, meetings: Meeting[], users: User[]): Row[] {
  const log = meetings.flatMap((m) => m.log.map((entry, i) => ({ entry, key: `${m.id}:${i}`, used: false })));
  return (channel.messages ?? []).map((m: ChannelMessage) => {
    const user = m.from_user_id ? users.find((u) => u.id === m.from_user_id) : undefined;
    if (m.from_kind === "human") return { key: m.id, speaker: { type: "human", user }, kind: "message", text: m.text, at: m.at };
    const hit = log.find(({ entry, used }) => {
      if (used) return false;
      if (m.from_kind === "manager") return isManager(entry.from) && entry.text === m.text;
      const mine = entry.data?.user_id ? entry.data.user_id === m.from_user_id : paOwner(entry.from, users)?.id === m.from_user_id;
      return mine && !isManager(entry.from) && m.text.startsWith(entry.text);
    });
    if (hit) {
      hit.used = true;
      const row = fromEntry(hit.entry, users, m.id);
      row.at = m.at;
      // A PA adds its owner's working hours after its free time when it speaks in a room.
      const extra = m.text.slice(hit.entry.text.length).trim();
      if (extra) row.tail = [row.tail, extra].filter(Boolean).join(" ");
      if (m.from_kind === "pa") row.speaker = { type: "pa", user };
      return row;
    }
    const row: Row = { key: m.id, speaker: m.from_kind === "manager" ? { type: "manager" } : { type: "pa", user }, kind: "message", text: m.text, at: m.at };
    const found = findRanges(m.text);
    if (found && m.from_kind === "pa" && / is free$/i.test(found.lead)) {
      Object.assign(row, found, { kind: "availability", lead: undefined, tail: found.tail.replace(/^\(\+\d+ more\)[\s.]*/, "") });
    } else if (found && found.ranges.length > 1) {
      Object.assign(row, found);
    }
    return row;
  });
}

// ---- who knows what ---------------------------------------------------------------------------

export interface PaFacts {
  user: User;
  /** Free ranges this PA handed over, or null while it has not answered. */
  shared: number | null;
  /** The days that free time falls on ("Fri 18"), as far as the labels say. Empty when nothing was shared. */
  days: string[];
  /** The owner's outside assistant was away, so the workspace calendar answered instead. */
  standIn: string | null;
  /** Its answer to the latest proposal. */
  answer: "accepted" | "declined" | "asked" | null;
}

export function paFacts(meeting: Meeting, users: User[]): PaFacts[] {
  const rows = transcriptRows(meeting, users);
  const lastProposal = rows.map((r) => r.kind).lastIndexOf("proposal");
  return meeting.participant_ids
    .map((id) => users.find((u) => u.id === id))
    .filter((u): u is User => !!u)
    .map((user) => {
      const mine = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.speaker.type === "pa" && r.speaker.user?.id === user.id);
      const availability = mine.find(({ r }) => r.kind === "availability")?.r;
      const note = mine.find(({ r }) => r.kind === "note")?.r;
      const reply = mine.filter(({ r, i }) => r.kind === "reply" && i > lastProposal).pop()?.r;
      const active = meeting.status === "collecting" || meeting.status === "confirming";
      return {
        user,
        shared: availability ? (availability.ranges?.length ?? 0) + (availability.outside ?? 0) : null,
        days: daysOf(availability?.ranges),
        standIn: note?.text ?? null,
        answer: reply ? (reply.accepted ? "accepted" : "declined") : lastProposal >= 0 && active ? "asked" : null,
      };
    });
}

/** A range chip reads "Fri 18 · 13:15–14:00": the part before the dot is its day. */
function daysOf(ranges: Range[] | undefined): string[] {
  return [...new Set((ranges ?? []).map((r) => r.label.split(" · ")[0]!.trim()).filter((d) => d && /\d/.test(d)))];
}

/** A free-standing room has no meeting log: what each PA shared is what it posted in the room. */
export function roomFacts(rows: Row[], people: User[]): PaFacts[] {
  return people.map((user) => {
    const said = rows.filter((r) => r.speaker.type === "pa" && r.speaker.user?.id === user.id);
    const availability = said.filter((r) => r.kind === "availability").pop();
    return {
      user,
      shared: availability ? (availability.ranges?.length ?? 0) + (availability.outside ?? 0) : null,
      days: daysOf(availability?.ranges),
      standIn: said.find((r) => /workspace calendar answers/i.test(r.text))?.text ?? null,
      answer: null,
    };
  });
}

/** PAs the manager is still waiting for, for the "waiting" line at the end of a live transcript. */
export function waitingOn(meeting: Meeting, users: User[]): User[] {
  if (meeting.status !== "collecting" && meeting.status !== "confirming") return [];
  if (meeting.discussion) return [];
  const facts = paFacts(meeting, users);
  if (meeting.log.length === 0) return [];
  const proposed = meeting.log.some((e) => e.kind === "proposal");
  return facts.filter((f) => (proposed ? f.answer === "asked" : f.shared === null)).map((f) => f.user);
}

/** Where a failed meeting stopped: before or after the first proposal. */
export function failedAt(meeting: Meeting): "collecting" | "confirming" {
  return meeting.log.some((e) => e.kind === "proposal") ? "confirming" : "collecting";
}
