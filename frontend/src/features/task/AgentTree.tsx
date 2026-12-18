import {
  Background,
  BackgroundVariant,
  Handle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus } from "lucide-react";
import { createContext, memo, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type { AgentNode, ID } from "@/api/types";
import { NeedsYouBadge, SourceIcon, sourceLabel, StatusDot, nodeStatus, statusInfo } from "@/components/app";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  buildTree,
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
 * The view fits the tree but never shrinks it below 80%; past that you pan. It follows the tree as it grows
 * until you move the canvas yourself, and "Fit" hands control back.
 */

const FIT_MIN_ZOOM = 0.8;
const FIT_PADDING = 24;
const TOOLBAR_SPACE = 56; // the floating toolbar at the top and the controls at the bottom

export interface AgentTreeHandle {
  /** Bring a node into view, opening collapsed ancestors if it is hidden. */
  focus(id: ID): void;
}

interface AgentTreeProps {
  nodes: AgentNode[];
  selectedId: ID | null;
  onSelect(id: ID | null): void;
  /** What the amber badge says on a waiting agent: "Needs you", "Needs Mara", or "Needs input" on a share link. */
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
  /** Agents below this one, at any depth; 0 for a leaf. */
  below: number;
  expanded: boolean;
  needs: string;
};
type CardNode = Node<CardData, "agent">;

const TreeActions = createContext<{ select(id: ID): void; toggle(id: ID): void }>({ select() {}, toggle() {} });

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

const NEEDS_YOU = () => "Needs you";

function TreeCanvas({ nodes, selectedId, onSelect, needsLabel = NEEDS_YOU, ref }: AgentTreeProps) {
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

  const [limit, setLimit] = useState<DepthLimit>(null);
  const [overrides, setOverrides] = useState<Overrides>({});
  const [focus, setFocus] = useState<{ id: ID; n: number } | null>(null);

  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const visible = visibleIds(tree, limit, overrides);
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
    const needs = agent.status === "waiting" ? needsLabel(agent) : "";
    const key = [agent.updated_at, agent.status, agent.summary, agent.name, pos.x, pos.y, w, below, expanded, selected, needs].join("~");
    const hit = cache.current.get(id);
    if (hit && hit.key === key && hit.node.data.agent === agent) return hit.node;
    const node: CardNode = {
      id,
      type: "agent",
      position: pos,
      width: w,
      height: h,
      handles: [
        { type: "target", position: Position.Left, x: 0, y: h / 2, width: 1, height: 1 },
        { type: "source", position: Position.Right, x: w, y: h / 2, width: 1, height: 1 },
      ],
      data: { agent, selected, below, expanded, needs },
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
    };
    cache.current.set(id, { key, node });
    return node;
  });

  const rfEdges: Edge[] = visible.flatMap((id) => {
    const parent = tree.parent.get(id);
    if (!parent || !placed.has(parent)) return [];
    const running = tree.byId.get(id)!.status === "running";
    return [
      {
        id: `${parent}>${id}`,
        source: parent,
        target: id,
        type: "smoothstep",
        pathOptions: { borderRadius: 8 },
        // Quiet by default; only the way into a running agent is accent and moves.
        animated: running,
        style: { stroke: running ? "var(--brand)" : "var(--border-strong)", strokeWidth: 1.5 },
        selectable: false,
        focusable: false,
      },
    ];
  });
  // Painted in order: the accent edges go last so a grey sibling never covers them.
  rfEdges.sort((a, b) => Number(!!a.animated) - Number(!!b.animated));

  // ---- viewport ----------------------------------------------------------------------------------
  const moved = useRef(false); // the user panned or zoomed: stop following the tree
  const fitted = useRef(false);

  const fit = (animate: boolean) => {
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
    const availW = width - FIT_PADDING * 2;
    const availH = height - TOOLBAR_SPACE * 2;
    const zoom = Math.min(1, Math.max(FIT_MIN_ZOOM, Math.min(availW / bw, availH / bh)));
    // Centre what fits. What does not fit starts at the lead, top-left, and the rest is a pan away.
    const root = placed.get(tree.roots[0]);
    const x = bw * zoom <= availW ? (width - bw * zoom) / 2 - minX * zoom : FIT_PADDING - minX * zoom;
    const y =
      bh * zoom <= availH
        ? (height - bh * zoom) / 2 - minY * zoom
        : Math.min(TOOLBAR_SPACE - minY * zoom, height / 2 - ((root?.y ?? minY) + h / 2) * zoom);
    void flow.setViewport({ x, y, zoom }, { duration: animate ? 300 : 0 });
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
    fit(true);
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
    const inView = left >= FIT_PADDING && top >= TOOLBAR_SPACE && left + w * view.zoom <= width - FIT_PADDING && top + h * view.zoom <= height - TOOLBAR_SPACE;
    if (inView) return;
    moved.current = true;
    void flow.setCenter(p.x + w / 2, p.y + h / 2, { zoom: Math.max(view.zoom, FIT_MIN_ZOOM), duration: 350 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, placed]);

  const focusNode = (id: ID) => {
    setOverrides((o) => reveal(tree, id, limit, o));
    setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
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
    }),
    [],
  );

  // ---- toolbar -----------------------------------------------------------------------------------
  const counts = countByStatus(nodes);
  const cycle = useRef<Record<string, number>>({});
  const jump = (status: string) => {
    const list = counts.get(status) ?? [];
    if (list.length === 0) return;
    const i = (cycle.current[status] ?? -1) + 1;
    cycle.current[status] = i;
    const target = list[i % list.length];
    onSelect(target.id);
    focusNode(target.id);
  };

  return (
    <TreeActions.Provider value={actions}>
      <div ref={frame} className="size-full">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={NODE_TYPES}
        // Also what makes the cards take pointer events at all: nothing else about them is interactive to React Flow.
        onNodeClick={(_, node) => actions.select(node.id)}
        onPaneClick={() => onSelect(null)}
        onMoveStart={(e) => {
          if (e) moved.current = true; // a gesture, not one of our own animations
        }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnDoubleClick={false}
        minZoom={0.4}
        maxZoom={1.5}
        className="bg-subtle"
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1.5} color="var(--border-strong)" />

        <Panel position="top-left" className="m-3 flex items-center gap-2">
          <div className="flex h-8 items-center gap-1 rounded-md border bg-background pr-0.5 pl-2.5">
            <span className="type-meta mr-1 text-muted-foreground">Depth</span>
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

        {/* Leaves room for the depth control on a narrow canvas; the chips wrap instead of covering it. */}
        <Panel position="top-right" className="m-3 max-w-[calc(100%-15rem)]">
          <ul className="flex flex-wrap justify-end gap-1.5" aria-label="Agents by status">
            {STATUS_ORDER.filter((s) => counts.has(s)).map((s) => {
              const n = counts.get(s)!.length;
              const asks = new Set(s === "waiting" ? counts.get(s)!.map(needsLabel) : []);
              const label = s !== "waiting" ? statusInfo(s).label : asks.size === 1 ? [...asks][0] : "Need input";
              return (
                <li key={s}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => jump(s)}
                        className={cn(
                          "flex h-8 items-center gap-1.5 rounded-md border bg-background px-2.5 text-13 outline-none transition-colors hover:border-border-strong focus-visible:ring-[3px] focus-visible:ring-ring/50",
                          s === "waiting" && "border-status-attention-border bg-status-attention-subtle text-status-attention-text",
                        )}
                      >
                        <StatusDot status={s} pulse={false} />
                        <span className="font-medium tabular-nums">{n}</span>
                        <span className={cn(s !== "waiting" && "text-muted-foreground")}>{label}</span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{n === 1 ? "Show this agent" : "Show the next one"}</TooltipContent>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel position="bottom-left" className="m-3 flex items-center gap-2">
          <div className="flex items-center rounded-md border bg-background p-0.5" role="group" aria-label="Zoom">
            <CanvasButton label="Zoom out" onClick={() => void flow.zoomOut({ duration: 150 })}>
              <Minus strokeWidth={1.5} />
            </CanvasButton>
            <CanvasButton label="Zoom in" onClick={() => void flow.zoomIn({ duration: 150 })}>
              <Plus strokeWidth={1.5} />
            </CanvasButton>
            <CanvasButton label="Fit the tree" onClick={refit}>
              <Maximize strokeWidth={1.5} />
            </CanvasButton>
          </div>
          <SourceLegend nodes={nodes} />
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
  // Alive: the accent on the border, the dot pulsing. The fill stays white; amber is the only filled node.
  running: "border-status-running/45 hover:border-status-running/80",
  waiting: "border-status-attention-border bg-status-attention-subtle hover:border-status-attention",
  failed: "border-status-failed/50 hover:border-status-failed",
  pending: "border-dashed border-border-strong",
  done: "border-border hover:border-border-strong",
  paused: "border-border hover:border-border-strong",
  stopped: "border-border hover:border-border-strong",
};

const AgentCard = memo(function AgentCard({ id, data }: NodeProps<CardNode>) {
  const { agent, selected, below, expanded, needs } = data;
  const actions = useContext(TreeActions);
  const status = nodeStatus(agent);
  const now = nowLine(agent);
  const quiet = status === "done" || status === "stopped";

  return (
    <div className="relative h-18 w-55 animate-in duration-300 fade-in-0 zoom-in-95">
      <Handle type="target" position={Position.Left} isConnectable={false} className="opacity-0!" />
      <HoverCard openDelay={600} closeDelay={80}>
        <HoverCardTrigger asChild>
          <div
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            aria-label={`${agent.name}, ${status === "waiting" && needs ? needs : statusInfo(status).label}`}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                actions.select(id);
              }
            }}
            className={cn(
              "flex size-full cursor-pointer flex-col justify-center gap-1 rounded-lg border bg-background px-3 text-left outline-none transition-[border-color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring/50",
              CARD_TONE[status] ?? CARD_TONE.done,
              selected && "border-brand ring-[3px] ring-brand/15 hover:border-brand",
            )}
          >
            <div className="flex items-center gap-2">
              {/* "Needs Mara" for a teammate's question, not "Needs you": the same words as the badge. */}
              <StatusDot status={status} label={status === "waiting" && needs ? needs : undefined} />
              {/* Finished agents step back by colour, not opacity: the text has to stay readable at 80% zoom. */}
              <span className={cn("type-title min-w-0 flex-1 truncate", quiet && "text-foreground-secondary")}>{agent.name}</span>
              <SourceIcon source={agent.source} tooltip={false} />
            </div>
            <p className={cn("type-small truncate text-muted-foreground", status === "waiting" && "text-status-attention-text")}>
              {now || agent.role || " "}
            </p>
          </div>
        </HoverCardTrigger>
        {/* The inspector already shows a selected agent in full. */}
        {!selected && (
          // It only informs, and it opens over the agent below: let clicks and the pointer pass through to that card.
          <HoverCardContent side="bottom" align="start" className="pointer-events-none grid w-80 gap-3 p-3">
            <div className="flex items-center gap-2">
              <span className="type-title min-w-0 flex-1 truncate">{agent.name}</span>
              <span className="type-meta shrink-0 text-muted-foreground">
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

      {status === "waiting" && <NeedsYouBadge label={needs} className="pointer-events-none absolute -top-2.5 right-2.5 bg-status-attention-subtle" />}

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
            "nodrag nopan type-meta absolute top-1/2 left-full z-10 flex h-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border bg-background text-muted-foreground outline-none transition-colors hover:border-border-strong hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
            expanded ? "w-5" : "translate-x-[-0.625rem] gap-0.5 border-border-strong pr-1 pl-1.5 text-foreground-secondary tabular-nums",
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
      <Handle type="source" position={Position.Right} isConnectable={false} className="opacity-0!" />
    </div>
  );
});

const NODE_TYPES = { agent: AgentCard };
