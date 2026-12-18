import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import type { CalendarEvent } from "@/api/types";
import { TimeSelect } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useMe } from "@/session";
import type { GridSelection } from "./TimeGrid";
import { atZone, parseHHMM, shortDayLabel, toHHMM, type Day } from "./zone";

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
    <div data-block="draft" className="flex h-full w-full flex-col overflow-hidden rounded-md border-l-2 border-brand bg-brand/20 px-1.5 py-0.5 text-xs leading-4 shadow-lift">
      <span className="truncate font-medium">{title.trim() || "New event"}</span>
      <span className="truncate font-mono text-brand">
        {toHHMM(selection.start)}–{toHHMM(selection.end)}
      </span>
    </div>
  );
  if (live) return block;

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>{block}</PopoverAnchor>
      <PopoverContent side="right" align="start" sideOffset={8} className="w-80 p-3">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !save.isPending) save.mutate();
          }}
        >
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a title" aria-label="Title" autoFocus autoComplete="off" />
          <div className="flex items-center gap-2">
            <span className="mr-auto text-13 text-foreground-secondary">{shortDayLabel(day)}</span>
            <TimeSelect value={toHHMM(selection.start)} onChange={(v) => onChange({ ...selection, start: parseHHMM(v) })} aria-label="Starts" />
            <span className="text-muted-foreground">–</span>
            <TimeSelect value={toHHMM(selection.end)} onChange={(v) => onChange({ ...selection, end: parseHHMM(v) || 1440 })} aria-label="Ends" />
          </div>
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
      </PopoverContent>
    </Popover>
  );
}
