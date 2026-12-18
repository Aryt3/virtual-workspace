import { dayKey, formatDate, formatTime } from "@/components/app";

/*
 * Days for the "window" of a meeting request. A day is a "YYYY-MM-DD" key in the signed-in user's time zone
 * (which need not be the browser's), so "Monday" means the user's Monday.
 */

/** The instant at which the user's clock shows `hhmm` on `day`. */
export function zoned(day: string, hhmm = "00:00"): Date {
  const want = Date.parse(`${day}T${hhmm}:00Z`);
  let t = want;
  for (let i = 0; i < 2; i++) t += want - Date.parse(`${dayKey(t)}T${formatTime(t)}:00Z`);
  return new Date(t);
}

export const today = () => dayKey(Date.now());

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The shadcn Calendar works with browser-local dates: only their year, month and day matter. */
export function toPicker(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}
export function fromPicker(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "Mon 21 Dec" for a day key. */
export const dayLabel = (day: string) => formatDate(zoned(day, "12:00"));

/** The search window as instants: from the first day (or now, if that is today) to the end of the last day. */
export function windowOf(from: string, to: string): { start: string; end: string } {
  const step = 30 * 60_000;
  const soon = Math.ceil(Date.now() / step) * step;
  return { start: new Date(Math.max(zoned(from).getTime(), soon)).toISOString(), end: zoned(addDays(to, 1)).toISOString() };
}
