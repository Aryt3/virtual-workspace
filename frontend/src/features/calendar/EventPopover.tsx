import type { ReactNode } from "react";
import { TimeSelect, zoneLabel } from "@/components/app";
import { PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useMe } from "@/session";
import { parseHHMM, shortDayLabel, toHHMM, type Day } from "./zone";

// A long event can fill the viewport. Anchor to its visible part, not an offscreen edge.
export function EventPopover({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <PopoverAnchor className="sticky top-1/2 h-px" />
      </div>
      <PopoverContent side="top" sideOffset={6} collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-4 wrap-anywhere">
        {children}
      </PopoverContent>
    </>
  );
}

interface TimeFieldsProps {
  day: Day;
  start: number;
  end: number;
  onStart(minutes: number): void;
  onEnd(minutes: number): void;
}

export function EventTimeFields({ day, start, end, onStart, onEnd }: TimeFieldsProps) {
  const me = useMe();
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      <div className="type-small col-span-3 flex flex-wrap justify-between gap-x-2 text-foreground-secondary">
        <time dateTime={day}>{shortDayLabel(day)}</time>
        <span className="text-muted-foreground">{zoneLabel(me.timezone)}</span>
      </div>
      <TimeSelect className="w-full" value={toHHMM(start)} onChange={(v) => onStart(parseHHMM(v))} aria-label="Starts" />
      <span className="text-muted-foreground">–</span>
      <TimeSelect className="w-full" value={toHHMM(end)} onChange={(v) => onEnd(parseHHMM(v) || 1440)} aria-label="Ends" />
    </div>
  );
}
