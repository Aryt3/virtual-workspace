/*
 * Calendar arithmetic in a named time zone, independent of the browser's own zone.
 *
 * The API speaks UTC instants; a calendar is drawn in wall-clock time. Everything here goes through two
 * conversions: `zoned` (instant -> civil day + minutes since local midnight) and `atZone` (the reverse).
 * A civil day is a "YYYY-MM-DD" string, so it can never drift by an hour or carry a hidden zone.
 */

/** A civil date, "YYYY-MM-DD". */
export type Day = string;

type Instant = number | string | Date;
const ms = (t: Instant) => (typeof t === "number" ? t : t instanceof Date ? t.getTime() : Date.parse(t));

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function wall(t: number, tz: string): Wall {
  const p: Record<string, number> = {};
  for (const part of partsFormatter(tz).formatToParts(t)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

const pad = (n: number) => String(n).padStart(2, "0");
const toDay = (y: number, mo: number, d: number): Day => `${y}-${pad(mo)}-${pad(d)}`;
const dayUtc = (day: Day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

/** The zone's offset from UTC at an instant, in milliseconds (positive east of Greenwich). */
function offsetAt(t: number, tz: string): number {
  const w = wall(t, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000;
}

/** An instant as the civil day and the minutes since midnight that a clock in `tz` shows. */
export function zoned(t: Instant, tz: string): { day: Day; minutes: number } {
  const w = wall(ms(t), tz);
  return { day: toDay(w.y, w.mo, w.d), minutes: w.h * 60 + w.mi };
}

/** The instant at which a clock in `tz` shows `minutes` past midnight on `day`. Minutes may exceed 1440. */
export function atZone(day: Day, minutes: number, tz: string): Date {
  const naive = dayUtc(day) + minutes * 60_000;
  // The offset depends on the answer, so settle it in two steps; the second catches a clock change in between.
  let t = naive - offsetAt(naive, tz);
  t = naive - offsetAt(t, tz);
  return new Date(t);
}

export function addDays(day: Day, n: number): Day {
  const d = new Date(dayUtc(day) + n * 86_400_000);
  return toDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** 0 = Monday ... 6 = Sunday. */
export function weekdayOf(day: Day): number {
  return (new Date(dayUtc(day)).getUTCDay() + 6) % 7;
}

export function weekStart(day: Day): Day {
  return addDays(day, -weekdayOf(day));
}

export function today(tz: string, now: Instant = Date.now()): Day {
  return zoned(now, tz).day;
}

export function isDay(value: string | null | undefined): value is Day {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dayUtc(value));
}

/** "HH:MM" (working hours as stored) to minutes since midnight. */
export function parseHHMM(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function toHHMM(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** A JS Date at local midnight of a civil day, for the day picker (which thinks in browser-local dates). */
export function dayToPickerDate(day: Day): Date {
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}
export function pickerDateToDay(date: Date): Day {
  return toDay(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

// ---- labels for civil days (zone-free, so they are formatted in UTC) -------------------------------------

const label = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const WEEKDAY = label({ weekday: "short" });
const WEEKDAY_LONG = label({ weekday: "long" });
const MONTH = label({ month: "long" });
const MONTH_SHORT = label({ month: "short" });

export const weekdayLabel = (day: Day) => WEEKDAY.format(dayUtc(day));
export const dayNumber = (day: Day) => Number(day.slice(8, 10));

/** "Friday 18 December 2026" */
export function longDayLabel(day: Day): string {
  return `${WEEKDAY_LONG.format(dayUtc(day))} ${dayNumber(day)} ${MONTH.format(dayUtc(day))} ${day.slice(0, 4)}`;
}

/** "Fri 18 Dec" */
export function shortDayLabel(day: Day): string {
  return `${weekdayLabel(day)} ${dayNumber(day)} ${MONTH_SHORT.format(dayUtc(day))}`;
}

/** "14 – 20 December 2026", "28 Dec 2026 – 3 Jan 2027" */
export function rangeLabel(first: Day, last: Day, compact = false): string {
  const [y1, y2] = [first.slice(0, 4), last.slice(0, 4)];
  if (first.slice(0, 7) === last.slice(0, 7)) return `${dayNumber(first)}–${dayNumber(last)} ${(compact ? MONTH_SHORT : MONTH).format(dayUtc(first))} ${y1}`;
  if (y1 === y2) return `${dayNumber(first)} ${MONTH_SHORT.format(dayUtc(first))} – ${dayNumber(last)} ${MONTH_SHORT.format(dayUtc(last))} ${y1}`;
  return `${dayNumber(first)} ${MONTH_SHORT.format(dayUtc(first))} ${y1} – ${dayNumber(last)} ${MONTH_SHORT.format(dayUtc(last))} ${y2}`;
}

/** ISO week number of a civil day. */
export function weekNumber(day: Day): number {
  const thursday = dayUtc(addDays(weekStart(day), 3));
  const jan1 = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1);
  return Math.floor((thursday - jan1) / (7 * 86_400_000)) + 1;
}

/** "UTC+1": the zone's offset on a given day, for the corner of the time axis. */
export function offsetLabel(tz: string, at: Instant = Date.now()): string {
  const minutes = Math.round(offsetAt(ms(at), tz) / 60_000);
  if (minutes === 0) return "UTC";
  const abs = Math.abs(minutes);
  return `UTC${minutes > 0 ? "+" : "−"}${Math.floor(abs / 60)}${abs % 60 ? `:${pad(abs % 60)}` : ""}`;
}

// ---- intervals (milliseconds, half-open) -----------------------------------------------------------------

export type Span = [number, number];

export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function intersectSpans(a: Span[], b: Span[]): Span[] {
  const out: Span[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i][0], b[j][0]);
    const hi = Math.min(a[i][1], b[j][1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return out;
}

/** `within` minus every span in `holes` (both merged and sorted). */
export function subtractSpans(within: Span[], holes: Span[]): Span[] {
  const out: Span[] = [];
  for (const [start, end] of within) {
    let cursor = start;
    for (const [a, b] of holes) {
      if (b <= cursor) continue;
      if (a >= end) break;
      if (a > cursor) out.push([cursor, a]);
      cursor = Math.max(cursor, b);
    }
    if (cursor < end) out.push([cursor, end]);
  }
  return out;
}

/**
 * A person's working time inside [from, to): their hours on each weekday of their own calendar, as instants.
 * A colleague's working day can straddle the viewer's midnight, so the days on either side are included.
 */
export function workingSpans(person: { timezone: string; work_start: string; work_end: string }, from: number, to: number): Span[] {
  const start = parseHHMM(person.work_start);
  const end = parseHHMM(person.work_end);
  const out: Span[] = [];
  const last = addDays(zoned(to, person.timezone).day, 1);
  for (let day = addDays(zoned(from, person.timezone).day, -1); day <= last; day = addDays(day, 1)) {
    if (weekdayOf(day) >= 5) continue;
    const a = Math.max(from, atZone(day, start, person.timezone).getTime());
    const b = Math.min(to, atZone(day, end <= start ? end + 1440 : end, person.timezone).getTime());
    if (b > a) out.push([a, b]);
  }
  return out;
}
