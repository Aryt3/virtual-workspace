import {
  Background,
  BackgroundVariant,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { ChevronLeft, ChevronRight, CircleAlert, CircleX, Maximize, Minus, Plus } from "lucide-react";
import { createContext, memo, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type { AgentNode, ID } from "@/api/types";
import { SourceIcon, sourceLabel, StatusDot, nodeStatus, statusInfo } from "@/components/app";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Branches } from "./Branches";
import {
  ancestry,
  type TreeModel,
  countByStatus,
  isExpanded,
  layoutTree,
  NODE_HEIGHT,
  NODE_WIDTH,
  nowLine,
  reveal,
  STATUS_ORDER,
  visibleIds,
  type DepthLimit,
  type Overrides,
} from "./tree";

/*
 * The live agent tree: left to right, one compact card per agent, whatever product it runs in.
 * The view uses an overview at lower zoom, and fits around the lead when a tree is too large. It follows the tree
 * until you move the canvas yourself, and "Fit" hands control back.
 */

const FIT_MIN_ZOOM = 0.8;
const FIT_PADDING = 24;
const duration = (ms: number) => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms;

export interface AgentTreeHandle {
  /** Bring a node into view, opening collapsed ancestors if it is hidden. */
  focus(id: ID): void;
}

interface AgentTreeProps {
  tree: TreeModel;
  nodes: AgentNode[];
  highlight: ID | null;
  onHighlight(id: ID | null): void;
  delegation?: ID | null;
  selectedId: ID | null;
  onSelect(id: ID | null): void;
  /** What the amber badge says on a waiting agent: "Needs you", "Waiting for Mara", or "Needs input" on a share link. */
  needsLabel?(agent: AgentNode): string;
  ref?: Ref<AgentTreeHandle>;
}

export function AgentTree(props: AgentTreeProps) {
  return (
    <ReactFlowProvider>
      <TreeCanvas {...props} />
    </ReactFlowProvider>
  );
}

type CardData = {
  agent: AgentNode;
  selected: boolean;
  traced: boolean;
  lead: boolean;
  /** Agents below this one, at any depth; 0 for a leaf. */
  below: number;
  expanded: boolean;
  needs: string;
};
type CardNode = Node<CardData, "agent">;

const TreeActions = createContext<{ select(id: ID): void; toggle(id: ID): void; highlight(id: ID | null): void; focus(id: ID): void }>({
  select() {}, toggle() {}, highlight() {}, focus() {},
});

/** The root font grows on projectors; the node card is sized in rem, so the layout has to follow. */
function useRootScale(): number {
  const read = () => parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
  const [scale, setScale] = useState(read);
  useEffect(() => {
    const onResize = () => setScale(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return scale;
}

function TreeCanvas({ tree, nodes, selectedId, onSelect, highlight, onHighlight, delegation, needsLabel = () => "Needs input", ref }: AgentTreeProps) {
  const flow = useReactFlow();
  const scale = useRootScale();
  const frame = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // On short landscape screens start with the lead and its direct reports.
  // All statuses remain actionable, even for agents hidden below this depth.
  const [depth, setLimit] = useState<DepthLimit>();
  const limit = depth === undefined ? (height > 0 && height < 380 && nodes.length > 6 ? 2 : null) : depth;
  const [overrides, setOverrides] = useState<Overrides>({});
  const [focus, setFocus] = useState<{ id: ID; keyboard?: boolean } | null>(null);

  const visible = visibleIds(tree, limit, overrides);
  const pathId = highlight ?? selectedId;
  const path = new Set(pathId ? ancestry(tree, pathId).map((node) => node.id) : []);
  // Layout depends on which nodes are shown and how they hang together, not on their text.
  const layoutKey = visible.map((id) => `${id}<${tree.parent.get(id) ?? ""}`).join("|");
  const placed = useMemo(
    () => layoutTree(tree, visible, scale),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layoutKey, scale],
  );
  const w = NODE_WIDTH * scale;
  const h = NODE_HEIGHT * scale;

  // ---- nodes and edges for React Flow -----------------------------------------------------------
  // Keep the same object for a node that did not change, so React Flow does not re-measure it.
  const cache = useRef(new Map<ID, { key: string; node: CardNode }>());
  const rfNodes: CardNode[] = visible.map((id) => {
    const agent = tree.byId.get(id)!;
    const pos = placed.get(id) ?? { x: 0, y: 0 };
    const below = tree.descendants.get(id) ?? 0;
    const expanded = isExpanded(tree, id, limit, overrides);
    const selected = id === selectedId;
    const traced = path.has(id);
    const lead = !tree.parent.get(id);
    const needs = nodeStatus(agent) === "waiting" ? needsLabel(agent) : "";
    const key = [pos.x, pos.y, w, below, expanded, selected, traced, lead, needs].join("~");
    const hit = cache.current.get(id);
    if (hit && hit.key === key && hit.node.data.agent === agent) return hit.node;
    const node: CardNode = {
      id,
      type: "agent",
      position: pos,
      zIndex: 3, // keep the expand control above the shared edge stems
      width: w,
      height: h,
      data: { agent, selected, traced, lead, below, expanded, needs },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
    };
    cache.current.set(id, { key, node });
    return node;
  });

  // ---- viewport ----------------------------------------------------------------------------------
  const narrow = width < 536 * scale;
  const toolbarSpace = (height < 380 ? 48 : 58) * scale;
  const moved = useRef(false); // the user panned or zoomed: stop following the tree
  const fitted = useRef(false);

  const fit = (animate: boolean, showAll = false) => {
    if (!width || !height || placed.size === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of placed.values()) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + w);
      maxY = Math.max(maxY, p.y + h);
    }
    const bw = maxX - minX;
    const bh = maxY - minY;
    const padding = width < 540 * scale ? 14 : FIT_PADDING;
    const availW = width - 2 * padding;
    const availH = height - toolbarSpace * 2;
    const min = showAll ? 0.1 : height < 380 ? 0.38 : narrow ? 0.32 : width < 800 * scale ? 0.48 : 0.68;
    const zoom = Math.min(1, Math.max(min, Math.min(availW / bw, availH / bh)));
    // Centre what fits. What does not fit starts at the lead, top-left, and the rest is a pan away.
    const root = placed.get(tree.roots[0]);
    const x = bw * zoom <= availW ? (width - bw * zoom) / 2 - minX * zoom : padding - minX * zoom;
    const y =
      bh * zoom <= availH
        ? (height - bh * zoom) / 2 - minY * zoom
        : Math.min(toolbarSpace - minY * zoom, height / 2 - ((root?.y ?? minY) + h / 2) * zoom);
    void flow.setViewport({ x, y, zoom }, { duration: animate ? duration(200) : 0 });
  };

  // Follow the tree as it grows or is folded, and the canvas as the split is dragged.
  useEffect(() => {
    if (!width || !height || moved.current) return;
    fit(fitted.current);
    fitted.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey, width, height, scale]);

  const refit = () => {
    moved.current = false;
    fit(true, true);
  };

  // Pan to a node once it is on screen (its ancestors may have just been opened).
  useEffect(() => {
    if (!focus) return;
    const p = placed.get(focus.id);
    if (!p) return;
    setFocus(null);
    // Already in plain view: leave the canvas where the user has it.
    const view = flow.getViewport();
    const left = p.x * view.zoom + view.x;
    const top = p.y * view.zoom + view.y;
    const inView = left >= FIT_PADDING && top >= toolbarSpace && left + w * view.zoom <= width - FIT_PADDING && top + h * view.zoom <= height - toolbarSpace;
    if (inView && (focus.keyboard || view.zoom >= 0.7)) return;
    moved.current = true;
    void flow.setCenter(p.x + w / 2, p.y + h / 2, {
      zoom: focus.keyboard ? view.zoom : Math.max(view.zoom, FIT_MIN_ZOOM),
      duration: focus.keyboard ? 0 : duration(220),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, placed]);

  const focusNode = (id: ID) => {
    setOverrides((o) => reveal(tree, id, limit, o));
    setFocus({ id });
  };
  useImperativeHandle(ref, () => ({ focus: focusNode }));

  // The cards read these through context; refs keep the context value, and so every card, stable.
  const onSelectRef = useRef<(id: ID) => void>(() => {});
  onSelectRef.current = (id) => onSelect(id === selectedId ? null : id);
  const toggleRef = useRef<(id: ID) => void>(() => {});
  toggleRef.current = (id) => setOverrides((o) => ({ ...o, [id]: !isExpanded(tree, id, limit, o) }));
  const actions = useMemo(
    () => ({
      select: (id: ID) => onSelectRef.current(id),
      toggle: (id: ID) => toggleRef.current(id),
      highlight: onHighlight,
      focus: (id: ID) => setFocus({ id, keyboard: true }),
    }),
    [onHighlight],
  );

  // Group the viewer's own questions separately so the first click always opens an answerable one.
  const counts = countByStatus(nodes);
  const waiting = counts.get("waiting") ?? [];
  const mine = waiting.filter((agent) => needsLabel(agent) === "Needs you");
  const others = waiting.filter((agent) => needsLabel(agent) !== "Needs you");
  const groups = [
    { status: "waiting", label: "Needs you", agents: mine },
    { status: "waiting", label: others.length === 1 ? needsLabel(others[0]) : "Needs input", agents: others },
    ...STATUS_ORDER.filter((s) => s !== "waiting").map((s) => ({ status: s, label: statusInfo(s).label, agents: counts.get(s) ?? [] })),
  ].filter((g) => g.agents.length);
  const compact = width < (225 + 102 * groups.length) * scale;
  const jump = (agents: AgentNode[]) => {
    const index = agents.findIndex((a) => a.id === selectedId);
    const target = agents[(index + 1) % agents.length];
    focusNode(target.id);
    onSelect(target.id);
  };

  return (
    <TreeActions.Provider value={actions}>
      <div ref={frame} className="size-full" onMouseLeave={() => onHighlight(null)}>
        <ReactFlow
          nodes={rfNodes}
          nodeTypes={NODE_TYPES}
          onNodeClick={(_, node) => actions.select(node.id)}
          onPaneClick={() => onSelect(null)}
          onMoveStart={(e) => {
            if (e) moved.current = true;
          }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          zoomOnDoubleClick={false}
          minZoom={0.1}
          maxZoom={1.6}
          className="agent-canvas"
        >
          <Background variant={BackgroundVariant.Lines} gap={narrow ? 48 : 32} lineWidth={0.8} color="var(--canvas-line)" />
          <Branches tree={tree} placed={placed} path={path} scale={scale} delegation={delegation} />
          <Panel position={narrow ? "bottom-right" : "top-left"} className="m-3!">
            <div className="flex h-8 items-center gap-1 rounded-lg border bg-background p-0.5">
              {!narrow && <span className="type-meta mx-1.5 text-muted-foreground">Depth</span>}
              <ToggleGroup
                type="single"
                size="sm"
                value={limit === null ? "all" : String(limit)}
                onValueChange={(v) => {
                  if (!v) return;
                  setLimit(v === "all" ? null : Number(v));
                  setOverrides({});
                  moved.current = false; // a new depth is a new picture: frame it
                }}
                aria-label="Levels shown"
                spacing={0.5}
              >
                {[1, 2, 3].map((d) => (
                  <ToggleGroupItem key={d} value={String(d)} className="h-6 min-w-6 rounded-sm px-1.5 text-13 tabular-nums" aria-label={`${d} ${d === 1 ? "level" : "levels"}`}>
                    {d}
                  </ToggleGroupItem>
                ))}
                <ToggleGroupItem value="all" className="h-6 rounded-sm px-2 text-13">
                  All
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </Panel>
          <Panel position={narrow ? "top-left" : "top-right"} className={cn("m-3!", narrow ? "max-w-[calc(100%-1.5rem)]" : "max-w-[calc(100%-13rem)]")}>
            <ul className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border bg-background p-0.5" aria-label="Agents by status">
              {groups.map(({ status, label, agents }) => {
                const n = agents.length;
                const attention = status === "waiting";
                return (
                  <li key={status + label}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${n} ${label}`}
                          onClick={() => jump(agents)}
                          className={cn(
                            "flex h-7 items-center gap-1.5 rounded-md px-2 text-13 whitespace-nowrap outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                            label === "Needs you" ? "needs-you-marker hover:brightness-95" : attention && "bg-status-attention-subtle text-status-attention-text hover:bg-status-attention-border/60",
                            status === "failed" && "text-status-failed hover:bg-status-failed-subtle",
                          )}
                        >
                          <StatusDot status={status} label={label} pulse={false} />
                          <span className="font-medium tabular-nums">{n}</span>
                          {(!compact || attention) && <span className={cn("max-w-32 truncate", !attention && status !== "failed" && "text-foreground-secondary")}>{label}</span>}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>{label} · {n === 1 ? "Show agent" : "Show next agent"}</TooltipContent>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </Panel>
          <Panel position="bottom-left" className="m-3! flex items-center gap-2">
            <div className="flex h-8 items-center rounded-lg border bg-background p-0.5" role="group" aria-label="Zoom">
              <CanvasButton label="Zoom out" onClick={() => { moved.current = true; void flow.zoomOut({ duration: duration(150) }); }}>
                <Minus strokeWidth={1.5} />
              </CanvasButton>
              {width >= 322 * scale && <ZoomReadout />}
              <CanvasButton label="Zoom in" onClick={() => { moved.current = true; void flow.zoomIn({ duration: duration(150) }); }}>
                <Plus strokeWidth={1.5} />
              </CanvasButton>
              <CanvasButton label="Fit the tree" onClick={refit}>
                <Maximize strokeWidth={1.5} />
              </CanvasButton>
            </div>
            {width >= 800 * scale && <SourceLegend nodes={nodes} />}
          </Panel>
        </ReactFlow>
      </div>
    </TreeActions.Provider>
  );
}

/** Where the agents on the canvas come from, with a count each: the key to the icon on every card. */
function SourceLegend({ nodes }: { nodes: AgentNode[] }) {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const key = sourceLabel(n.source); // unknown sources share "External"
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const bySource = new Map(nodes.map((n) => [sourceLabel(n.source), n.source]));
  return (
    <ul aria-label="Agents by source" className="flex h-8 items-center gap-3 rounded-md border bg-background px-2.5">
      {[...counts].map(([label, n]) => (
        <li key={label} className="flex items-center gap-1.5 text-13 text-foreground-secondary">
          <SourceIcon source={bySource.get(label)!} tooltip={false} />
          {SHORT_SOURCE[label] ?? label}
          <span className="text-muted-foreground tabular-nums">{n}</span>
        </li>
      ))}
    </ul>
  );
}
const SHORT_SOURCE: Record<string, string> = { "Personal assistant": "PA", "Virtual Workspace": "Workspace" };

function ZoomReadout() {
  const percent = useViewportStore((s) => Math.round(s.transform[2] * 100));
  return <span className="w-11 text-center font-mono text-xs text-foreground-secondary">{percent}%</span>;
}

function CanvasButton({ label, onClick, children }: { label: string; onClick(): void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-6.5 text-foreground-secondary" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

// ---- the node card -------------------------------------------------------------------------------

const CARD_TONE: Record<string, string> = {
  running: "agent-running border-brand/40 hover:border-brand/70",
  waiting: "border-status-attention/60 bg-status-attention-subtle hover:border-status-attention",
  failed: "border-status-failed/50 bg-status-failed-subtle hover:border-status-failed",
  pending: "border-dashed border-status-pending/80",
  paused: "border-border-strong bg-muted text-foreground-secondary",
};

const AgentCard = memo(function AgentCard({ id, data }: NodeProps<CardNode>) {
  const { agent, selected, traced, lead, below, expanded, needs } = data;
  const actions = useContext(TreeActions);
  // Compensate for the transform at laptop widths. Lose secondary lines before
  // the name or the reason a branch needs attention becomes too small to read.
  const density = useViewportStore(({ transform: [, , zoom] }) =>
    zoom < 0.46 ? "map" : zoom < 0.64 ? "compact" : zoom < 0.79 ? "brief" : zoom < 0.95 ? "medium" : "full",
  );
  const compact = density === "map" || density === "compact";
  const status = nodeStatus(agent);
  const mine = needs === "Needs you";
  const now = nowLine(agent);
  const quiet = status === "done" || status === "stopped";

  return (
    <div className="relative size-full" onMouseEnter={() => actions.highlight(id)} onMouseLeave={() => actions.highlight(null)}>
      <HoverCard openDelay={600} closeDelay={80}>
        <HoverCardTrigger asChild>
          <div
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            aria-label={`${agent.name}, ${needs || statusInfo(status).label}`}
            onFocus={(e) => {
              if (e.currentTarget.matches(":focus-visible")) {
                actions.highlight(id);
                actions.focus(id);
              }
            }}
            onBlur={() => actions.highlight(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                actions.select(id);
              }
            }}
            className={cn(
              "flex size-full cursor-pointer flex-col justify-center gap-1.5 rounded-lg border bg-background px-3 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring/50",
              CARD_TONE[status] ?? "border-border-strong/85 hover:border-status-pending",
              mine && "border-status-attention",
              traced && !selected && "border-brand/60 ring-2 ring-brand/10",
              selected && "border-brand ring-[3px] ring-brand/15 hover:border-brand",
            )}
          >
            <div className={cn("flex items-center gap-1.5", quiet && "text-foreground-secondary")}>
              {!compact && (
                <SourceIcon source={agent.source} tooltip={false} className={cn(
                  "size-6 items-center justify-center rounded-md bg-muted [&>svg]:size-3.5",
                  density !== "full" && "size-5",
                  status === "running" && "bg-brand-subtle text-brand",
                  status === "waiting" && "bg-status-attention-border/60 text-status-attention-text",
                  status === "failed" && "bg-status-failed-border/60 text-status-failed",
                  lead && "bg-primary text-primary-foreground",
                )} />
              )}
              <span className={cn(
                "min-w-0 flex-1 font-medium",
                compact ? "line-clamp-2 wrap-anywhere" : "truncate",
                density === "map" && "text-[1.8125rem] leading-8",
                density === "compact" && "text-xl",
                density === "brief" && "text-[1.0625rem] leading-5 tracking-tight",
                density === "medium" && "text-base leading-5 tracking-tight",
                density === "full" && "type-title",
                lead && "font-semibold",
              )}>{agent.name}</span>
              {((!needs && status !== "failed") || density === "map") && (
                <StatusDot status={status} label={needs || undefined} className={cn(
                  density === "brief" && "mr-1 scale-125",
                  compact && "mr-2 scale-150",
                  density === "map" && "mr-4 scale-200",
                  mine && "needs-you-marker question-indicator rounded-full",
                )} />
              )}
            </div>
            {!compact && (
              <p className={cn(
                "line-clamp-2 min-h-9 wrap-anywhere text-foreground-secondary",
                density === "brief" && "text-[0.9375rem] leading-5",
                density === "medium" && "type-body",
                density === "full" && "type-small",
                status === "waiting" && "text-status-attention-text",
              )}>
                {now || agent.role || " "}
              </p>
            )}
          </div>
        </HoverCardTrigger>
        {/* The inspector already shows a selected agent in full. */}
        {!selected && (
          <HoverCardContent side="bottom" align="start" className="pointer-events-none grid w-80 max-w-[calc(100vw-1rem)] grid-cols-1 gap-3 p-3 wrap-anywhere">
            <div className="flex items-center gap-2">
              <span className="type-title min-w-0 flex-1">{agent.name}</span>
              <span className="type-meta max-w-1/2 text-right text-muted-foreground">
                {[agent.role, sourceLabel(agent.source)].filter(Boolean).join(" · ")}
              </span>
            </div>
            {agent.goal && (
              <div className="grid gap-0.5">
                <span className="type-meta text-muted-foreground">Goal</span>
                <p className="type-small line-clamp-6 whitespace-pre-wrap text-foreground-secondary">{agent.goal}</p>
              </div>
            )}
            {now && (
              <div className="grid gap-0.5">
                <span className="type-meta text-muted-foreground">Now</span>
                <p className="type-small line-clamp-4 whitespace-pre-wrap text-foreground-secondary">{now}</p>
              </div>
            )}
          </HoverCardContent>
        )}
      </HoverCard>

      {density !== "map" && (needs || status === "failed") && (
        <span className={cn(
          "pointer-events-none absolute -top-2.5 right-2.5 flex max-w-[90%] items-center gap-1 rounded-md border px-1.5 font-medium",
          density === "full" ? "type-meta h-5" : density === "medium" ? "h-5 text-sm" : "h-6 text-base",
          needs ? "border-status-attention/45 bg-status-attention-subtle text-status-attention-text" : "border-status-failed/40 bg-status-failed-subtle text-status-failed",
          mine && "needs-you-marker question-indicator border-status-attention/60",
        )}>
          {needs ? <CircleAlert className="size-3.5 shrink-0" aria-hidden /> : <CircleX className="size-3.5 shrink-0" aria-hidden />}
          <span className="truncate">{needs || "Failed"}</span>
        </span>
      )}

      {below > 0 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.toggle(id);
          }}
          aria-expanded={expanded}
          aria-label={expanded ? `Hide the ${below} ${below === 1 ? "agent" : "agents"} under ${agent.name}` : `Show the ${below} ${below === 1 ? "agent" : "agents"} under ${agent.name}`}
          className={cn(
            "nodrag nopan type-meta absolute top-1/2 left-full z-10 flex h-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border-strong bg-background text-muted-foreground outline-none transition-colors after:absolute after:-inset-1.5 hover:border-brand hover:text-brand focus-visible:ring-[3px] focus-visible:ring-ring/50",
            expanded ? "w-5" : "translate-x-[-0.625rem] gap-0.5 pr-1 pl-1.5 text-foreground-secondary tabular-nums",
            density === "brief" && "scale-125 after:-inset-2",
            density === "compact" && "scale-150 after:-inset-2",
            density === "map" && "scale-200 after:-inset-2",
          )}
        >
          {expanded ? (
            <ChevronLeft className="size-3" strokeWidth={2} aria-hidden />
          ) : (
            <>
              +{below}
              <ChevronRight className="size-3" strokeWidth={2} aria-hidden />
            </>
          )}
        </button>
      )}
    </div>
  );
});

const NODE_TYPES = { agent: AgentCard };
