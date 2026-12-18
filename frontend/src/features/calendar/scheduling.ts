// The manager rounds UTC instants, not local clock minutes (pa/service.py and pa/slots.py).
const GRID = 30 * 60_000;
export const DURATIONS = [15, 30, 45, 60];

export function meetingWindow(start: number, end: number, now: number) {
  const first = Math.ceil(Math.max(start, now) / GRID) * GRID;
  const durations = DURATIONS.filter((minutes) => first + minutes * 60_000 <= end);
  return { first, durations };
}
