import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { cn } from "@/lib/utils";
import { longDayLabel, toHHMM } from "./zone";

/*
 * The time grid both calendar views are drawn on: a column per day (my week) or per person (team), a shared
 * time axis on the left, blocks placed by their minutes since midnight. It knows nothing about events,
 * meetings or people; the views hand it columns of positioned blocks.
 *
 * Aim to show 07:00 to 20:00. Shorter screens can scroll rather than compress event titles.
 */

const FIRST_HOUR = 7;
const HOURS_IN_VIEW = 13;
const SNAP = 15;
const GUTTER = 68;
const MIN_BLOCK = 20;
/** Room above 07:00 and below 20:00, so the first and last hour labels are not cut in half. */
const PAD = 12;

export interface GridBlock {
  key: string;
  /** Minutes since midnight on the column's day, already clipped to 0..1440. */
  start: number;
  end: number;
  /** Fills its box (`h-full w-full`). */
  content: ReactNode;
  /** Already over: drawn fainter, the way a paper diary's past pages fade. */
  past?: boolean;
}

export interface GridColumn {
  key: string;
  header: ReactNode;
  blocks: GridBlock[];
  /** Working time in minutes since midnight; everything else in the column is tinted. */
  working: [number, number][];
  /** Draw the current-time line here. */
  now?: boolean;
}

export interface AllDayItem {
  key: string;
  /** First and last column index it spans, inclusive. */
  from: number;
  to: number;
  content: ReactNode;
}

export interface GridSelection {
  /** Column the pointer went down in. */
  column: string;
  start: number;
  end: number;
}

interface TimeGridProps {
  columns: GridColumn[];
  focusColumn?: string;
  allDay?: AllDayItem[];
  /** Minute ranges tinted across every column (where everyone is free). */
  bands?: { start: number; end: number }[];
  /** Minutes since midnight now, when the visible range includes today. */
  nowMinutes?: number | null;
  /** "column": a selection belongs to one column. "band": it runs across all of them. */
  select: "column" | "band";
  onSelect(selection: GridSelection): void;
  /** The selection being made or edited; drawn through `renderDraft`. */
  draft?: GridSelection | null;
  renderDraft(selection: GridSelection, live: boolean): ReactNode;
  minColumnWidth?: number;
  /** Top-left corner: the time zone the axis is in. */
  corner?: ReactNode;
  className?: string;
}

export function TimeGrid({ columns, focusColumn, allDay = [], bands = [], nowMinutes, select, onSelect, draft, renderDraft, minColumnWidth = 132, corner, className }: TimeGridProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [hourH, setHourH] = useState(56);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [offset, setOffset] = useState(0);
  const topHour = useRef<number | null>(null);
  const positioned = useRef(0);
  const ppm = hourH / 60;
  const { key: locationKey } = useLocation();

  // One hour is a thirteenth of the space under the header, so the working day fits without scrolling.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const header = head.current?.offsetHeight ?? 0;
      const space = el.clientHeight - header;
      // Reserve sticky edges for event focus only. Applying scroll padding to the whole grid
      // also scrolls the sticky navigation itself back to midnight on focus.
      el.style.setProperty("--grid-head", `${header + PAD}px`);
      el.style.setProperty("--grid-axis", `${GUTTER}px`);
      setWidth(Math.max(0, el.clientWidth - GUTTER));
      setHeight(space);
      if (space > 0) setHourH(Math.max(56, Math.min(120, Math.floor((space - 2 * PAD) / HOURS_IN_VIEW))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (head.current) ro.observe(head.current);
    return () => ro.disconnect();
  }, []);
  // Short screens prioritize working hours and the current time.
  // Once someone scrolls, preserve their own position instead, including through header reflows.
  const visibleHours = (height - 2 * PAD) / hourH;
  const startHour = visibleHours >= 11 ? FIRST_HOUR : visibleHours >= 7 ? 8 : 9;
  const clockHour = nowMinutes != null && nowMinutes >= 6 * 60 && nowMinutes < 20 * 60 ? nowMinutes / 60 : null;
  const openHour = clockHour == null ? startHour : Math.floor(Math.min(clockHour, Math.max(startHour, clockHour - visibleHours + 1)));
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || height <= 0) return;
    el.scrollTop = (topHour.current ?? openHour) * hourH - PAD;
    positioned.current = el.scrollTop;
  }, [hourH, height, openHour]);

  // Fit whole columns and bring the requested day into view, even after a jump within this week.
  const visible = Math.min(columns.length, Math.max(2, Math.floor(width / minColumnWidth)));
  const columnWidth = width / visible;
  const overflow = columns.length > visible;
  const nudge = (direction: number) => {
    if (!scroller.current) return;
    const current = Math.round(scroller.current.scrollLeft / columnWidth);
    scroller.current.scrollLeft = (current + direction) * columnWidth;
  };
  const focusIndex = columns.findIndex((c) => c.key === focusColumn);
  useLayoutEffect(() => {
    if (!scroller.current || focusIndex < 0) return;
    const first = Math.max(0, focusIndex - Math.floor((visible - 1) / 2));
    scroller.current.scrollLeft = first * columnWidth;
  }, [locationKey, focusIndex, visible, columnWidth]);

  // Mouse/pen drag selects. A finger can tap, but any swipe belongs to the native scroller.
  const [live, setLive] = useState<GridSelection | null>(null);
  const drag = useRef<{ id: number; at: number; x: number; y: number; moved: boolean } | null>(null);
  const cancel = () => {
    drag.current = null;
    setLive(null);
  };
  useLayoutEffect(cancel, [locationKey]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  const minutesAt = (y: number) => {
    const rect = body.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1440, ((y - rect.top) / rect.height) * 1440));
  };

  const gestures = (column: string, band?: { start: number; end: number }) => {
    const range = (at: number, to: number): GridSelection => {
      const anchor = Math.min(1440 - SNAP, Math.floor(at / SNAP) * SNAP);
      const start = Math.max(band?.start ?? 0, Math.min(anchor, Math.floor(to / SNAP) * SNAP));
      const end = Math.min(band?.end ?? 1440, Math.max(anchor + SNAP, Math.ceil(to / SNAP) * SNAP));
      return { column, start, end };
    };
    const choose = (at: number) => {
      const start = Math.min(1380, Math.floor(at / 30) * 30);
      onSelect({ column, ...(band ?? { start, end: start + 60 }) });
    };
    return {
      onPointerDown(e: React.PointerEvent) {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, at: minutesAt(e.clientY), x: e.clientX, y: e.clientY, moved: false };
      },
      onPointerMove(e: React.PointerEvent) {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        if (e.pointerType === "touch") {
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) cancel();
          return;
        }
        if (!d.moved && Math.abs(e.clientY - d.y) < 4) return;
        d.moved = true;
        setLive(range(d.at, minutesAt(e.clientY)));
      },
      onPointerUp(e: React.PointerEvent) {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        cancel();
        if (e.pointerType === "touch" && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) return;
        if (d.moved) onSelect(range(d.at, minutesAt(e.clientY)));
        else choose(d.at);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onClick(e: React.MouseEvent) {
        // Keyboard and assistive-technology activations have no pointer sequence.
        if (!e.detail) choose(((topHour.current ?? openHour) + Math.min(2, visibleHours / 2)) * 60);
      },
    };
  };

  const shown = live ?? draft ?? null;
  const template = `repeat(${columns.length}, minmax(0, 1fr))`;
  const minWidth = GUTTER + columnWidth * columns.length;
  const box = (start: number, end: number) => ({ top: start * ppm, height: Math.max((end - start) * ppm, MIN_BLOCK) });
  const firstToday = columns.findIndex((c) => c.now);
  const nowOn = nowMinutes != null && firstToday >= 0;

  return (
    <div
      ref={scroller}
      data-slot="time-grid"
      className={cn("relative min-h-0 flex-1 overflow-auto overscroll-contain border-t [overflow-anchor:none]", className)}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (Math.abs(el.scrollTop - positioned.current) > 1) topHour.current = (el.scrollTop + PAD) / hourH;
        setOffset(el.scrollLeft);
      }}
    >
      {/* The initial scrollLeft needs the full width immediately, even under reduced-motion rules. */}
      <div className="transition-none" style={{ minWidth }}>
        {/* Column headers and the all-day row stay put while the day scrolls under them. */}
        <div ref={head} className="sticky top-0 z-30 border-b bg-background">
          <div className="relative flex">
            <div className="sticky left-0 z-10 flex shrink-0 flex-col items-center justify-center bg-background" style={{ width: GUTTER }}>
              {corner}
              {overflow && (
                <div className="flex items-center">
                  {[-1, 1].map((dir) => (
                    <button
                      type="button"
                      key={dir}
                      aria-label={`Show ${dir === -1 ? "previous" : "next"} ${select === "column" ? "day column" : "teammate"}`}
                      disabled={dir === -1 ? offset < 1 : offset >= columnWidth * columns.length - width - 1}
                      onClick={() => nudge(dir)}
                      className="grid h-6 w-7 place-items-center rounded-sm text-foreground-secondary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:text-border-strong"
                    >
                      {dir === -1 ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="grid min-w-0 flex-1" style={{ gridTemplateColumns: template }}>
              {columns.map((c) => (
                <div key={c.key} className="min-w-0 border-l">
                  {c.header}
                </div>
              ))}
            </div>
            {overflow && (
              <div className="pointer-events-none absolute inset-0 flex items-end" aria-hidden>
                <div className="sticky h-0.5 bg-border" style={{ left: GUTTER, width }}>
                  <div className="h-full rounded-full bg-muted-foreground/60" style={{ width: `${100 * visible / columns.length}%`, transform: `translateX(${offset * visible / columns.length}px)` }} />
                </div>
              </div>
            )}
          </div>
          {allDay.length > 0 && (
            <div className="flex border-t">
              <div className="type-meta sticky left-0 z-10 flex shrink-0 items-center justify-center bg-background text-muted-foreground" style={{ width: GUTTER }}>Requests</div>
              <div className="relative min-w-0 flex-1">
                <div className="pointer-events-none absolute inset-0 grid" style={{ gridTemplateColumns: template }} aria-hidden>
                  {columns.map((c) => (
                    <div key={c.key} className="border-l" />
                  ))}
                </div>
                <div className="relative grid max-h-[20dvh] grid-flow-row-dense gap-y-1 overflow-y-auto py-1" style={{ gridTemplateColumns: template }}>
                  {allDay.map((a) => (
                    <div key={a.key} className="relative min-w-0 px-1" style={{ gridColumn: `${a.from + 1} / ${a.to + 2}` }}>
                      {a.content}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex" style={{ height: 24 * hourH }}>
          {/* Time axis */}
          <div className="sticky left-0 z-20 shrink-0 bg-background" style={{ width: GUTTER }} aria-hidden>
            <div className="relative h-full">
              {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => {
                // Keep hour labels on their exact grid line. The live clock replaces just the one it covers.
                if (nowOn && Math.abs(h * 60 - nowMinutes!) * ppm < 22) return null;
                return (
                  <span
                    key={h}
                    className="absolute right-3 -translate-y-1/2 font-mono text-xs text-muted-foreground after:absolute after:top-1/2 after:-right-3 after:h-px after:w-1.5 after:bg-border-strong"
                    style={{ top: h * hourH }}
                  >
                    {toHHMM(h * 60)}
                  </span>
                );
              })}
              {nowOn && (
                <span
                  data-now-label
                  className="type-meta absolute right-2 -translate-y-1/2 rounded-md bg-brand px-1.5 py-0.5 font-mono text-brand-foreground after:absolute after:top-1/2 after:-right-2 after:h-px after:w-2 after:bg-brand"
                  style={{ top: `clamp(12px, ${nowMinutes! * ppm}px, 100% - 12px)` }}
                >
                  {toHHMM(nowMinutes!)}
                </span>
              )}
            </div>
          </div>

          <div
            ref={body}
            className="relative isolate grid min-w-0 flex-1"
            style={{
              gridTemplateColumns: template,
              backgroundImage: "linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
              backgroundSize: `100% ${hourH}px`,
            }}
          >
            {columns.map((c) => (
              <Column key={c.key} column={c} ppm={ppm}>
                {select === "column" && (
                  <button
                    type="button"
                    data-surface
                    aria-label={`Add event on ${longDayLabel(c.key)}`}
                    className="absolute inset-0 cursor-crosshair! outline-none select-none focus-visible:bg-brand/5 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
                    {...gestures(c.key)}
                  />
                )}
                {select === "column" && shown?.column === c.key && (
                  <div className="absolute right-2 left-0 z-20" style={box(shown.start, shown.end)}>
                    {renderDraft(shown, !!live)}
                  </div>
                )}
              </Column>
            ))}

            {/* Across every column: where everyone is free, and a selection in band mode. */}
            {bands.map((b) => (
              <button
                type="button"
                key={`${b.start}-${b.end}`}
                data-free-band
                aria-label={`Everyone is free, ${columns.length} people, ${toHHMM(b.start)}–${toHHMM(b.end)}. Request a meeting`}
                className="group absolute inset-x-0 flex items-center border-y border-brand/20 bg-brand-subtle text-left text-brand-hover transition-colors outline-none select-none hover:bg-brand/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                style={{ top: b.start * ppm, height: (b.end - b.start) * ppm }}
                {...gestures(columns[0].key, b)}
              >
                <span className="type-meta sticky z-2 flex items-center gap-2 px-3" style={{ left: GUTTER }}>
                  <CalendarPlus className="size-3.5" aria-hidden />
                  {overflow ? `All ${columns.length} people free` : "Everyone is free"}
                  <span className="font-mono">{toHHMM(b.start)}–{toHHMM(b.end)}</span>
                  <span className="hidden border-l border-brand/25 pl-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 @xl/calendar:inline">Click or drag to request</span>
                </span>
              </button>
            ))}
            {/* Under the opaque blocks, never over text. No free-standing mark on a neighbouring event. */}
            {nowOn && (
              <div className="pointer-events-none absolute inset-x-0 z-1 grid h-px" style={{ top: nowMinutes! * ppm, gridTemplateColumns: template }} aria-hidden>
                {columns.map((c, i) => <span key={c.key} data-now={c.now || undefined} className={cn(c.now ? "bg-brand" : i < firstToday && "bg-brand/25")} />)}
              </div>
            )}
            {select === "band" && shown && (
              <div className="absolute inset-x-0 z-20 px-1" style={box(shown.start, shown.end)}>
                {renderDraft(shown, !!live)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Column({ column, ppm, children }: { column: GridColumn; ppm: number; children: ReactNode }) {
  const lanes = useMemo(() => layoutLanes(column.blocks, ppm), [column.blocks, ppm]);
  const off = useMemo(() => complement(column.working), [column.working]);
  return (
    <div className="relative min-w-0 border-l" data-column={column.key}>
      {off.map(([a, b]) => (
        <div key={a} className="pointer-events-none absolute inset-x-0 bg-muted/70" style={{ top: a * ppm, height: (b - a) * ppm }} data-off-hours />
      ))}
      {column.blocks.map((b) => {
        const l = lanes.get(b.key)!;
        return (
          <div
            key={b.key}
            className={cn("absolute z-10 px-0.5 [container-type:size] hover:z-20 focus-within:z-20", l.height < MIN_BLOCK ? "pb-px" : "pb-0.5")}
            data-past={b.past || undefined}
            style={{ top: b.start * ppm, height: l.height, left: `${(100 * l.lane) / l.lanes}%`, width: `${(100 * l.span) / l.lanes}%` }}
          >
            {b.content}
          </div>
        );
      })}
      {children}
    </div>
  );
}

function complement(working: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let cursor = 0;
  for (const [a, b] of [...working].sort((x, y) => x[0] - y[0])) {
    if (a > cursor) out.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < 1440) out.push([cursor, 1440]);
  return out;
}

/** Overlapping blocks share the column's width side by side, the way every calendar does it. */
function layoutLanes(blocks: GridBlock[], ppm: number) {
  const out = new Map<string, { lane: number; lanes: number; span: number; height: number }>();
  const items = blocks
    .map((b) => ({ key: b.key, start: b.start, end: b.end, lane: 0 }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  // Don't turn two adjacent appointments into an apparent clash just to pad a short title.
  items.forEach((item, i) => {
    const next = items[i + 1]?.start ?? 1440;
    item.end = Math.max(item.end, item.start + 14 / ppm, Math.min(next, item.start + MIN_BLOCK / ppm));
  });
  let cluster: typeof items = [];
  let clusterEnd = -1;
  const flush = () => {
    const laneEnds: number[] = [];
    for (const it of cluster) {
      let lane = laneEnds.findIndex((end) => end <= it.start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = it.end;
      it.lane = lane;
    }
    for (const it of cluster) {
      let span = 1;
      while (it.lane + span < laneEnds.length && !cluster.some((o) => o.lane === it.lane + span && o.start < it.end && o.end > it.start)) span++;
      out.set(it.key, { lane: it.lane, lanes: laneEnds.length, span, height: (it.end - it.start) * ppm });
    }
    cluster = [];
  };
  for (const it of items) {
    if (cluster.length && it.start >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return out;
}

/** The current time, refreshed twice a minute: enough for a line that moves a pixel a minute. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
