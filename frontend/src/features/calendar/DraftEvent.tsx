import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import type { CalendarEvent } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useMe } from "@/session";
import { EventPopover, EventTimeFields } from "./EventPopover";
import type { GridSelection } from "./TimeGrid";
import { atZone, toHHMM, type Day } from "./zone";

interface Props {
  /** The column is the day. */
  selection: GridSelection;
  /** Still being dragged: draw the block, hold the form back. */
  live: boolean;
  onChange(selection: GridSelection): void;
  onClose(): void;
  onSaved(event: CalendarEvent): void;
}

/** The event being drawn on my week, and the small form that names it. Enter saves, Escape drops it. */
export function DraftEvent({ selection, live, onChange, onClose, onSaved }: Props) {
  const me = useMe();
  const day: Day = selection.column;
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const valid = selection.end > selection.start;

  const save = useMutation({
    mutationFn: () =>
      api.createCalendarEvent(me.id, {
        title: title.trim() || "Untitled",
        start: atZone(day, selection.start, me.timezone).toISOString(),
        end: atZone(day, selection.end, me.timezone).toISOString(),
        notes: notes.trim(),
      }),
    onSuccess: onSaved,
  });

  const block = (
    <div data-block="draft" className="flex h-full w-full flex-col-reverse justify-end overflow-hidden rounded-md border-l-2 border-brand bg-brand-subtle px-1.5 py-0.5 text-xs leading-4 shadow-lift">
      <span className="shrink-0 truncate font-medium">{title.trim() || "New event"}</span>
      <span className="shrink-0 truncate font-mono text-brand">
        {toHHMM(selection.start)}–{toHHMM(selection.end)}
      </span>
    </div>
  );
  if (live) return block;

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      {block}
      <EventPopover>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !save.isPending) save.mutate();
          }}
        >
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a title" aria-label="Title" autoFocus autoComplete="off" />
          <EventTimeFields day={day} start={selection.start} end={selection.end} onStart={(start) => onChange({ ...selection, start })} onEnd={(end) => onChange({ ...selection, end })} />
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes, only for you and your PA" aria-label="Notes" rows={2} className="min-h-0 resize-none" />
          {(!valid || save.isError) && (
            <p role="alert" className="type-small text-destructive">
              {!valid ? "The end must be after the start." : (save.error as Error).message}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" disabled={!valid || save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </EventPopover>
    </Popover>
  );
}
