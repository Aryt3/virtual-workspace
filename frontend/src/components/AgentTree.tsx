import dagre from "@dagrejs/dagre";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import type { AgentNode, ID } from "../api/types";
import { SourceBadge, Status, StatusIcon } from "./ui";

const NODE_W = 236;

/** Nodes have no "paused" status: a paused agent is `waiting` with activity "Paused". Show it as paused. */
export function shownStatus(n: AgentNode): string {
  return n.status === "waiting" && n.meta?.activity === "Paused" ? "paused" : n.status;
}
const NODE_H = 148;

type TreeNodeData = { agent: AgentNode; hidden: number; selected: boolean };
type TreeNode = Node<TreeNodeData, "agent">;

interface Layout {
  depthOf: Map<ID, number>;
  maxDepth: number;
  descendants: Map<ID, number>;
}

function analyse(nodes: AgentNode[]): Layout {
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<ID, AgentNode[]>();
  const roots: AgentNode[] = [];
  for (const n of nodes) {
    if (n.parent_id && ids.has(n.parent_id)) {
      if (!kids.has(n.parent_id)) kids.set(n.parent_id, []);
      kids.get(n.parent_id)!.push(n);
    } else roots.push(n);
  }
  const depthOf = new Map<ID, number>();
  const descendants = new Map<ID, number>();
  let maxDepth = 0;
  const walk = (n: AgentNode, d: number): number => {
    depthOf.set(n.id, d);
    maxDepth = Math.max(maxDepth, d);
    let count = 0;
    for (const c of kids.get(n.id) ?? []) count += 1 + walk(c, d + 1);
    descendants.set(n.id, count);
    return count;
  };
  roots.forEach((r) => walk(r, 0));
  return { depthOf, maxDepth, descendants };
}

export function AgentTree(props: { nodes: AgentNode[]; selectedId?: ID | null; onSelect?: (id: ID | null) => void }) {
  return (
    <ReactFlowProvider>
      <TreeInner {...props} />
    </ReactFlowProvider>
  );
}

function TreeInner({ nodes, selectedId, onSelect }: { nodes: AgentNode[]; selectedId?: ID | null; onSelect?: (id: ID | null) => void }) {
  const info = useMemo(() => analyse(nodes), [nodes]);
  const levels = info.maxDepth + 1;
  const [shown, setShown] = useState<number | null>(null); // levels shown; null = all
  const limit = Math.min(shown ?? levels, levels);
  const flow = useReactFlow();

  const visible = nodes.filter((n) => (info.depthOf.get(n.id) ?? 0) < limit);
  const visibleKey = visible.map((n) => n.id).sort().join(",");

  const positions = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "TB", nodesep: 16, ranksep: 48, marginx: 8, marginy: 8 });
    g.setDefaultEdgeLabel(() => ({}));
    // Stable order: by creation, so siblings don't jump around as summaries change.
    const ordered = [...visible].sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const n of ordered) g.setNode(n.id, { width: NODE_W, height: NODE_H });
    for (const n of ordered) if (n.parent_id && g.hasNode(n.parent_id)) g.setEdge(n.parent_id, n.id);
    dagre.layout(g);
    const out = new Map<ID, { x: number; y: number }>();
    for (const id of g.nodes()) {
      const p = g.node(id);
      out.set(id, { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey]);

  const rfNodes: TreeNode[] = visible.map((n) => {
    const d = info.depthOf.get(n.id) ?? 0;
    return {
      id: n.id,
      type: "agent",
      position: positions.get(n.id) ?? { x: 0, y: 0 },
      data: { agent: n, hidden: d === limit - 1 ? (info.descendants.get(n.id) ?? 0) : 0, selected: n.id === selectedId },
      draggable: false,
      connectable: false,
    };
  });
  const rfEdges: Edge[] = visible
    .filter((n) => n.parent_id && positions.has(n.parent_id))
    .map((n) => ({
      id: `${n.parent_id}-${n.id}`,
      source: n.parent_id!,
      target: n.id,
      type: "smoothstep",
      animated: n.status === "running",
      className: `edge-${n.status}`,
    }));

  useEffect(() => {
    const t = setTimeout(() => flow.fitView({ padding: 0.12, duration: 250, maxZoom: 1 }), 30);
    return () => clearTimeout(t);
  }, [visibleKey, flow]);

  const counts = nodes.reduce<Record<string, number>>((acc, n) => {
    const st = shownStatus(n);
    acc[st] = (acc[st] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="tree">
      <div className="tree-bar">
        <label className="depth">
          <span>Depth</span>
          <input
            type="range"
            min={1}
            max={Math.max(1, levels)}
            value={limit}
            onChange={(e) => setShown(Number(e.target.value))}
            aria-valuetext={`${limit} of ${levels} levels`}
            disabled={levels <= 1}
          />
          <span className="depth-val">
            {limit} of {levels} {levels === 1 ? "level" : "levels"}
          </span>
        </label>
        <ul className="tree-counts" aria-label="Agents by status">
          {(["running", "waiting", "paused", "pending", "done", "failed", "stopped"] as const)
            .filter((s) => counts[s])
            .map((s) => (
              <li key={s} className={`st-${s}`}>
                <StatusIcon status={s} size={12} />
                {counts[s]} {s === "waiting" ? "need input" : s}
              </li>
            ))}
        </ul>
      </div>
      <div className="tree-canvas">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          onNodeClick={(_, n) => onSelect?.(n.id === selectedId ? null : n.id)}
          onPaneClick={() => onSelect?.(null)}
          nodesDraggable={false}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          minZoom={0.2}
          maxZoom={1.5}
        >
          <Background gap={20} size={1} color="var(--grid)" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
      </div>
    </div>
  );
}

function AgentNodeView({ data }: NodeProps<TreeNode>) {
  const a = data.agent;
  const status = shownStatus(a);
  return (
    <div className={`agent st-${status}${data.selected ? " agent-selected" : ""}`}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div className="agent-head">
        <span className={`agent-status st-${status}`} title={status}>
          <StatusIcon status={status} size={15} />
        </span>
        <span className="agent-name">{a.name}</span>
        <SourceBadge source={a.source} />
      </div>
      <div className="agent-role">
        {a.role || "agent"}
        <Status status={status} />
      </div>
      <dl className="agent-text">
        <dt>Goal</dt>
        <dd title={a.goal}>{a.goal || "—"}</dd>
        <dt>Now</dt>
        <dd title={a.summary}>{a.summary || (a.status === "pending" ? "Not started" : "—")}</dd>
      </dl>
      {data.hidden > 0 && <div className="agent-more">+{data.hidden} below</div>}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
}

const NODE_TYPES = { agent: AgentNodeView };
