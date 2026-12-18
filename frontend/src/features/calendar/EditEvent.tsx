import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import type { CalendarEvent } from "@/api/types";
import { TimeSelect } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useMe } from "@/session";
import { useEventCache } from "./data";
import { addDays, atZone, parseHHMM, shortDayLabel, toHHMM, zoned } from "./zone";

/** The form behind "Edit" in an event's popover: title, start, end, notes. Enter saves. */
export function EditEvent({ event, onDone }: { event: CalendarEvent; onDone(): void }) {
  const me = useMe();
  const cache = useEventCache(me.id);
  const from = zoned(event.start, me.timezone);
  const to = zoned(event.end, me.timezone);
  // Times are edited within the event's day. One that runs over several days keeps its times here.
  const oneDay = to.day === from.day || (to.day === addDays(from.day, 1) && to.minutes === 0);
  const [title, setTitle] = useState(event.title);
  const [notes, setNotes] = useState(event.notes);
  const [start, setStart] = useState(from.minutes);
  const [end, setEnd] = useState(to.day === from.day ? to.minutes : 1440);
  const valid = !oneDay || end > start;

  const save = useMutation({
    mutationFn: () =>
      api.patchCalendarEvent(me.id, event.id, {
        title: title.trim() || "Untitled",
        notes: notes.trim(),
        ...(oneDay && {
          start: atZone(from.day, start, me.timezone).toISOString(),
          end: atZone(from.day, end, me.timezone).toISOString(),
        }),
      }),
    onSuccess: (saved) => {
      cache.replace(saved);
      onDone();
    },
  });

  return (
    <form
      className="grid gap-3"
      aria-label="Edit event"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !save.isPending) save.mutate();
      }}
    >
      <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a title" aria-label="Title" autoFocus autoComplete="off" />
      {oneDay && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-full text-13 text-foreground-secondary">{shortDayLabel(from.day)}</span>
          <TimeSelect value={toHHMM(start)} onChange={(v) => setStart(parseHHMM(v))} aria-label="Starts" />
          <span className="text-muted-foreground">–</span>
          <TimeSelect value={toHHMM(end)} onChange={(v) => setEnd(parseHHMM(v) || 1440)} aria-label="Ends" />
        </div>
      )}
      <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes, only for you and your PA" aria-label="Notes" rows={2} className="min-h-0 resize-none" />
      {(!valid || save.isError) && (
        <p role="alert" className="type-small text-destructive">
          {!valid ? "The end must be after the start." : (save.error as Error).message}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" disabled={!valid || save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** "Delete this event?" inside the popover, so nothing is removed by one stray click. */
export function DeleteEvent({ event, onCancel, onDone }: { event: CalendarEvent; onCancel(): void; onDone(): void }) {
  const me = useMe();
  const cache = useEventCache(me.id);
  const remove = useMutation({
    mutationFn: () => api.deleteCalendarEvent(me.id, event.id),
    onSuccess: () => {
      cache.remove(event.id);
      onDone();
    },
  });
  return (
    <div className="grid gap-3" role="alertdialog" aria-label="Delete this event?">
      <div className="grid gap-1">
        <p className="type-title">Delete this event?</p>
        <p className="type-small text-muted-foreground">“{event.title}” is removed from your calendar. This cannot be undone.</p>
      </div>
      {remove.isError && (
        <p role="alert" className="type-small text-destructive">
          {(remove.error as Error).message}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} autoFocus>
          Cancel
        </Button>
        <Button type="button" variant="destructive" size="sm" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {remove.isPending ? "Deleting…" : "Delete"}
        </Button>
      </div>
    </div>
  );
}
