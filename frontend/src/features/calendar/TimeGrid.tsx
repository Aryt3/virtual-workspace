import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { toHHMM } from "./zone";

/*
 * The time grid both calendar views are drawn on: a column per day (my week) or per person (team), a shared
 * time axis on the left, blocks placed by their minutes since midnight. It knows nothing about events,
 * meetings or people; the views hand it columns of positioned blocks.
 *
 * The whole day is there, but one hour is sized so that 07:00 to 20:00 fills the viewport exactly and the
 * grid opens scrolled to 07:00.
 */

const FIRST_HOUR = 7;
const HOURS_IN_VIEW = 13;
const SNAP = 15;
const GUTTER = 56;
/** Px between the centre of the now-badge and the centre of an hour label for both to be readable: one line of text, which grows with the root font size on large screens. */
const NOW_CLEARANCE = (typeof document === "undefined" ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) + 2;
/** Room above 07:00 and below 20:00, so the first and last hour labels are not cut in half. */
const PAD = 10;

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
  allDay?: AllDayItem[];
  /** Minute ranges tinted across every column (where everyone is free). */
  bands?: { start: number; end: number; label?: string }[];
  /** Minutes since midnight now, when the visible range includes today. */
  nowMinutes?: number | null;
  /** "column": a selection belongs to one column. "band": it runs across all of them. */
  select: "column" | "band";
  onSelect(selection: GridSelection, how: "drag" | "click"): void;
  /** The selection being made or edited; drawn through `renderDraft`. */
  draft?: GridSelection | null;
  renderDraft(selection: GridSelection, live: boolean): ReactNode;
  minColumnWidth?: number;
  /** Top-left corner: the time zone the axis is in. */
  corner?: ReactNode;
  className?: string;
}

export function TimeGrid({ columns, allDay = [], bands = [], nowMinutes, select, onSelect, draft, renderDraft, minColumnWidth = 120, corner, className }: TimeGridProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [hourH, setHourH] = useState(52);
  const topHour = useRef(FIRST_HOUR);
  const ppm = hourH / 60;

  // One hour is a thirteenth of the space under the header, so the working day fits without scrolling.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const space = el.clientHeight - (head.current?.offsetHeight ?? 0);
      if (space > 0) setHourH(Math.max(40, Math.min(120, Math.floor((space - 2 * PAD) / HOURS_IN_VIEW))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (head.current) ro.observe(head.current);
    return () => ro.disconnect();
  }, []);
  // Keep the same hour at the top when the hour height changes (first measure, window resize).
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = topHour.current * hourH - PAD;
  }, [hourH]);

  // ---- selecting a time range with the pointer ------------------------------------------------------
  const [live, setLive] = useState<GridSelection | null>(null);
  const drag = useRef<{ column: string; anchor: number; y: number; moved: boolean } | null>(null);
  const minutesAt = useCallback(
    (clientY: number) => {
      const top = body.current?.getBoundingClientRect().top ?? 0;
      return Math.max(0, Math.min(1440, ((clientY - top) / hourH) * 60));
    },
    [hourH],
  );
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const begin = (column: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const at = minutesAt(e.clientY);
    drag.current = { column, anchor: Math.floor(at / SNAP) * SNAP, y: e.clientY, moved: false };

    const range = (clientY: number): GridSelection => {
      const d = drag.current!;
      const to = minutesAt(clientY);
      const start = Math.min(d.anchor, Math.floor(to / SNAP) * SNAP);
      const end = Math.max(d.anchor + SNAP, Math.ceil(to / SNAP) * SNAP);
      return { column: d.column, start, end: Math.min(1440, end) };
    };
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (!d.moved && Math.abs(ev.clientY - d.y) < 4) return;
      d.moved = true;
      setLive(range(ev.clientY));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
      drag.current = null;
      setLive(null);
    };
    const up = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (d.moved) onSelectRef.current(range(ev.clientY), "drag");
      else {
        const start = Math.min(1380, Math.floor(at / 30) * 30);
        onSelectRef.current({ column: d.column, start, end: start + 60 }, "click");
      }
      stop();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") stop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
  };

  const shown = live ?? draft ?? null;
  const template = `repeat(${columns.length}, minmax(${minColumnWidth}px, 1fr))`;
  const minWidth = GUTTER + columns.length * minColumnWidth;
  const box = (start: number, end: number) => ({ top: start * ppm, height: Math.max((end - start) * ppm, 16) });
  const nowOn = nowMinutes != null && columns.some((c) => c.now);

  return (
    <div
      ref={scroller}
      data-slot="time-grid"
      className={cn("relative min-h-0 flex-1 overflow-auto overscroll-contain border-t [overflow-anchor:none]", className)}
      onScroll={(e) => (topHour.current = (e.currentTarget.scrollTop + PAD) / hourH)}
    >
      <div style={{ minWidth }}>
        {/* Column headers and the all-day row stay put while the day scrolls under them. */}
        <div ref={head} className="sticky top-0 z-30 border-b bg-background">
          <div className="flex">
            <div className="sticky left-0 z-10 flex shrink-0 items-end justify-end bg-background pr-2 pb-1.5" style={{ width: GUTTER }}>
              {corner}
            </div>
            <div className="grid min-w-0 flex-1" style={{ gridTemplateColumns: template }}>
              {columns.map((c) => (
                <div key={c.key} className="min-w-0 border-l">
                  {c.header}
                </div>
              ))}
            </div>
          </div>
          {allDay.length > 0 && (
            <div className="flex border-t">
              <div className="sticky left-0 z-10 shrink-0 bg-background" style={{ width: GUTTER }} />
              <div className="relative min-w-0 flex-1">
                <div className="pointer-events-none absolute inset-0 grid" style={{ gridTemplateColumns: template }} aria-hidden>
                  {columns.map((c) => (
                    <div key={c.key} className="border-l" />
                  ))}
                </div>
                <div className="relative grid grid-flow-row-dense gap-y-0.5 py-1" style={{ gridTemplateColumns: template }}>
                  {allDay.map((a) => (
                    <div key={a.key} className="min-w-0 px-0.5" style={{ gridColumn: `${a.from + 1} / ${a.to + 2}` }}>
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
                // Next to the now-badge the hour stays on screen: it steps aside, up or down, by as much as the badge covers.
                const gap = nowOn ? (h * 60 - nowMinutes!) * ppm : Infinity;
                const nudge = Math.abs(gap) < NOW_CLEARANCE ? (gap < 0 ? -1 : 1) * (NOW_CLEARANCE - Math.abs(gap)) : 0;
                return (
                  <span
                    key={h}
                    className={cn("absolute right-2 -translate-y-1/2 font-mono text-xs text-muted-foreground", nowOn && Math.abs(gap) < 1.5 && "invisible")}
                    style={{ top: h * hourH + nudge }}
                  >
                    {toHHMM(h * 60)}
                  </span>
                );
              })}
              {nowOn && (
                <span className="absolute right-1 -translate-y-1/2 rounded-sm bg-brand px-1 font-mono text-xs font-medium text-brand-foreground" style={{ top: nowMinutes! * ppm }}>
                  {toHHMM(nowMinutes!)}
                </span>
              )}
            </div>
          </div>

          <div
            ref={body}
            className="relative grid min-w-0 flex-1"
            style={{
              gridTemplateColumns: template,
              backgroundImage: "linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
              backgroundSize: `100% ${hourH}px`,
              backgroundPositionY: -1,
            }}
          >
            {columns.map((c) => (
              <Column key={c.key} column={c} ppm={ppm} box={box} onPointerDown={(e) => begin(c.key, e)}>
                {select === "column" && shown?.column === c.key && (
                  <div className="absolute right-2 left-0 z-20" style={box(shown.start, shown.end)}>
                    {renderDraft(shown, !!live)}
                  </div>
                )}
                {c.now && nowMinutes != null && (
                  <div className="pointer-events-none absolute inset-x-0 z-30 h-0.5 -translate-y-1/2 bg-brand" style={{ top: nowMinutes * ppm }} data-now />
                )}
              </Column>
            ))}

            {/* Across every column: where everyone is free, and a selection in band mode. */}
            {bands.map((b) => (
              <div
                key={`${b.start}-${b.end}`}
                data-free-band
                className="pointer-events-none absolute inset-x-0 border-y border-brand/15 bg-brand/[0.06]"
                style={{ top: b.start * ppm, height: (b.end - b.start) * ppm }}
              >
                {b.label && <span className="absolute top-1 left-2 text-xs font-medium text-brand">{b.label}</span>}
              </div>
            ))}
            {select === "band" && shown && (
              <div className="absolute inset-x-0 z-20 px-1" style={box(shown.start, shown.end)}>
                {renderDraft(shown, !!live)}
              </div>
            )}
            {nowOn && (
              <span
                className="pointer-events-none absolute z-30 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand"
                style={{ top: nowMinutes! * ppm, left: `${(columns.findIndex((c) => c.now) / columns.length) * 100}%` }}
                aria-hidden
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Column({ column, ppm, box, onPointerDown, children }: { column: GridColumn; ppm: number; box: (s: number, e: number) => { top: number; height: number }; onPointerDown: (e: React.PointerEvent) => void; children: ReactNode }) {
  const lanes = useMemo(() => layoutLanes(column.blocks, 18 / ppm), [column.blocks, ppm]);
  const off = useMemo(() => complement(column.working), [column.working]);
  return (
    <div className="relative min-w-0 border-l" data-column={column.key}>
      {off.map(([a, b]) => (
        <div key={a} className="pointer-events-none absolute inset-x-0 bg-muted/60" style={{ top: a * ppm, height: (b - a) * ppm }} data-off-hours />
      ))}
      {/* The empty grid is the drawing surface; blocks sit above it and keep their own clicks. */}
      <div className="absolute inset-0 cursor-crosshair touch-none" onPointerDown={onPointerDown} data-surface />
      {column.blocks.map((b) => {
        const l = lanes.get(b.key)!;
        const pos = box(b.start, b.end);
        return (
          <div
            key={b.key}
            className={cn("absolute z-10 pr-px pb-px", b.past && "opacity-60")}
            style={{ top: pos.top, height: pos.height, left: `calc(${l.lane / l.lanes} * (100% - 2px))`, width: `calc(${l.span / l.lanes} * (100% - 2px))` }}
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
function layoutLanes(blocks: GridBlock[], minMinutes: number): Map<string, { lane: number; lanes: number; span: number }> {
  const out = new Map<string, { lane: number; lanes: number; span: number }>();
  const items = blocks
    .map((b) => ({ key: b.key, start: b.start, end: Math.max(b.end, b.start + minMinutes), lane: 0 }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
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
      out.set(it.key, { lane: it.lane, lanes: laneEnds.length, span });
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
