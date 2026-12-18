/*
 * The one place dates and times are formatted. 24-hour clock, in the signed-in user's time zone
 * (the session sets it; before sign-in it is the browser's). Never call toLocale*String in a screen.
 */

let zone: string | undefined;
const cache = new Map<string, Intl.DateTimeFormat>();

/** Called by the session when the user is known or changes their time zone. */
export function setTimeZone(tz: string | null | undefined): void {
  if ((tz ?? undefined) === zone) return;
  try {
    if (tz) new Intl.DateTimeFormat("en-GB", { timeZone: tz }); // throws on an unknown zone
    zone = tz ?? undefined;
  } catch {
    zone = undefined;
  }
  cache.clear();
}

export function getTimeZone(): string {
  return zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

type Input = string | number | Date;
const toDate = (v: Input) => (v instanceof Date ? v : new Date(v));

function fmt(key: string, options: Intl.DateTimeFormatOptions, tz?: string): Intl.DateTimeFormat {
  const k = `${key}|${tz ?? ""}`;
  let f = cache.get(k);
  if (!f) cache.set(k, (f = new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? zone, hourCycle: "h23", ...options })));
  return f;
}

function parts(f: Intl.DateTimeFormat, d: Date): Record<string, string> {
  return Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
}

/** "14:05". Pass `tz` only to show a time in someone else's zone. */
export function formatTime(v: Input, tz?: string): string {
  return fmt("t", { hour: "2-digit", minute: "2-digit" }, tz).format(toDate(v));
}

/** "Tue 22 Dec", with the year when it is not this year. */
export function formatDate(v: Input, tz?: string): string {
  const d = toDate(v);
  const p = parts(fmt("d", { weekday: "short", day: "numeric", month: "short", year: "numeric" }, tz), d);
  const thisYear = parts(fmt("d", { weekday: "short", day: "numeric", month: "short", year: "numeric" }, tz), new Date()).year;
  return `${p.weekday} ${p.day} ${p.month}${p.year === thisYear ? "" : ` ${p.year}`}`;
}

/** "Tue 22 Dec, 14:05" */
export function formatDateTime(v: Input, tz?: string): string {
  return `${formatDate(v, tz)}, ${formatTime(v, tz)}`;
}

/** "2026-12-22" in the user's zone: a stable key for grouping by day. */
export function dayKey(v: Input, tz?: string): string {
  const p = parts(fmt("k", { year: "numeric", month: "2-digit", day: "2-digit" }, tz), toDate(v));
  return `${p.year}-${p.month}-${p.day}`;
}

/** "Tue 22 · 10:00–11:00", or "Tue 22 · 23:30 – Wed 23 · 00:30" across midnight. */
export function formatRange(start: Input, end?: Input | null, tz?: string): string {
  const day = (v: Input) => {
    const p = parts(fmt("r", { weekday: "short", day: "numeric" }, tz), toDate(v));
    return `${p.weekday} ${p.day}`;
  };
  const head = `${day(start)} · ${formatTime(start, tz)}`;
  if (!end) return head;
  if (dayKey(start, tz) === dayKey(end, tz)) return `${head}–${formatTime(end, tz)}`;
  return `${head} – ${day(end)} · ${formatTime(end, tz)}`;
}

/** Age of a moment: "now", "5m", "3h", "2d", then the date. */
export function formatAgo(v: Input, now: number = Date.now()): string {
  const s = Math.max(0, (now - toDate(v).getTime()) / 1000);
  if (s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return formatDate(v);
}

/** Length of a span: "45s", "12m", "1h 05m". For run chips such as "Running · 12m". */
export function formatDuration(start: Input, end: Input = Date.now()): string {
  const s = Math.max(0, Math.round((toDate(end).getTime() - toDate(start).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** "09:00–17:00" working hours, as stored ("HH:MM" in the person's own zone). */
export function formatHours(start: string, end: string): string {
  return `${start}–${end}`;
}

/** Short zone label for a person: "Vienna" from "Europe/Vienna". */
export function zoneLabel(tz: string): string {
  return (tz.split("/").pop() ?? tz).replace(/_/g, " ");
}
