// node --experimental-strip-types --test tests/meetings.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { agenda, groupOf } from "../src/features/meetings/schedule.ts";

const start = Date.parse("2026-12-18T23:45:00+01:00");
const end = start + 30 * 60_000;
const meeting = {
  id: "cross-midnight",
  status: "scheduled",
  created_at: "2025-01-01T00:00:00Z",
  slot_start: "2026-12-18T23:45:00+01:00",
  slot_end: "2026-12-19T00:15:00+01:00",
};

test("a booked slot is active at start, past at end, independent of creation time and time zone", () => {
  assert.equal(groupOf(meeting, start - 1), "Upcoming");
  assert.equal(groupOf(meeting, start), "In progress");
  assert.equal(groupOf(meeting, end - 1), "In progress");
  assert.equal(groupOf(meeting, end), "Past");
});

test("proposals, failed requests and incomplete slots never count as booked time", () => {
  assert.equal(groupOf({ ...meeting, status: "confirming" }, end), "Proposed holds");
  assert.equal(groupOf({ ...meeting, status: "collecting" }, start), "Requests");
  assert.equal(groupOf({ ...meeting, status: "failed" }, start), "Not scheduled");
  for (const slot_end of [null, "invalid", meeting.slot_start, meeting.created_at]) {
    assert.equal(groupOf({ ...meeting, slot_end }, end), "Time unavailable");
  }
});

test("upcoming bookings sort nearest first, past newest first and only standalone rooms get rows", () => {
  const later = { ...meeting, id: "later", slot_start: new Date(end).toISOString(), slot_end: new Date(end + 60_000).toISOString() };
  const rooms = [{ id: "attached", meeting_id: meeting.id }, { id: "standalone", meeting_id: null }];
  const upcoming = agenda([later, meeting], rooms, start - 1);
  assert.deepEqual(upcoming.find((g) => g.group === "Upcoming").items.map((i) => i.meeting.id), [meeting.id, later.id]);
  assert.deepEqual(upcoming.find((g) => g.group === "Rooms").items.map((i) => i.room.id), ["standalone"]);
  const past = agenda([meeting, later], [], end + 60_000);
  assert.deepEqual(past[0].items.map((i) => i.meeting.id), [later.id, meeting.id]);
});
