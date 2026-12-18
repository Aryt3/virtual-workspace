import type { Channel, Meeting } from "@/api/types";

export type Item = { kind: "meeting"; meeting: Meeting } | { kind: "room"; room: Channel };

const ORDER = ["In progress", "Proposed holds", "Requests", "Upcoming", "Rooms", "Past", "Not scheduled", "Time unavailable"] as const;
export type Group = (typeof ORDER)[number];

/** A confirming slot is a hold, not a booking. A missing or invalid boundary is not evidence of a past meeting. */
export function slotOf(meeting: Meeting) {
  const start = Date.parse(meeting.slot_start ?? "");
  const end = Date.parse(meeting.slot_end ?? "");
  return end > start ? { start, end } : null;
}

export function groupOf(meeting: Meeting, now: number): Group {
  const slot = slotOf(meeting);
  if (meeting.status === "failed") return "Not scheduled";
  if (meeting.status === "confirming" && slot) return "Proposed holds";
  if (meeting.status !== "scheduled") return "Requests";
  if (!slot) return "Time unavailable";
  if (slot.end <= now) return "Past";
  return slot.start <= now ? "In progress" : "Upcoming";
}

/** Only undated requests and standalone rooms use creation order. */
export function agenda(meetings: Meeting[], channels: Channel[], now: number) {
  const buckets = new Map<Group, { item: Item; order: number }[]>();
  function add(group: Group, item: Item, order: number) {
    const rows = buckets.get(group) ?? [];
    rows.push({ item, order });
    buckets.set(group, rows);
  }
  for (const meeting of meetings) {
    const group = groupOf(meeting, now);
    const slot = slotOf(meeting);
    const order = slot && (meeting.status === "scheduled" || meeting.status === "confirming")
      ? (group === "Past" ? -slot.end : slot.start)
      : -(Date.parse(meeting.created_at ?? "") || 0);
    add(group, { kind: "meeting", meeting }, order);
  }
  for (const room of channels) {
    if (!room.meeting_id) add("Rooms", { kind: "room", room }, -(Date.parse(room.created_at ?? "") || 0));
  }
  return ORDER.flatMap((group) => {
    const rows = buckets.get(group);
    return rows ? [{ group, items: rows.sort((a, b) => a.order - b.order).map((row) => row.item) }] : [];
  });
}
