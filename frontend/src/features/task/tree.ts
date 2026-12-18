import type { AgentNode, ID, Run } from "@/api/types";
import { nodeStatus } from "@/components/app";
import { stepLine } from "./steps";

/*
 * The agent tree as data: who is under whom, what is visible at the chosen depth, and where each node sits.
 * No React in here, so the canvas, the inspector and the agents table can all read the same model.
 */

/** Node size at a 16px root font; the canvas scales both with the root font (112.5% on projectors). */
export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 88;
const RANK_GAP = 52; // between a parent and its children (horizontal): three levels fit a 1440px screen at 100%
const SIBLING_GAP = 22; // between siblings (vertical)
const ROOT_GAP = 16; // extra room between two separate trees

/**
 * A task keeps the agents of every earlier run. Show this run's own agents, plus agents reported from
 * elsewhere (assistants, Dots, Grok), which belong to the task and not to one run.
 */
export function currentRunNodes(nodes: AgentNode[], run: Pick<Run, "id"> | null): AgentNode[] {
  return nodes.filter((n) => {
    const runId = n.meta?.run_id as string | undefined;
    return !runId || (!!run && runId === run.id);
  });
}

/** The one line that says what an agent is doing now. A waiting agent shows its question. */
export function nowLine(n: AgentNode): string {
  const activity = typeof n.meta?.activity === "string" ? n.meta.activity : "";
  const status = nodeStatus(n);
  if (status === "paused") return "Paused";
  if (status === "waiting" && activity) return activity.replace(/^Waiting for an answer:\s*/, "");
  // Agents write a little Markdown; a one-line card reads better without the marks.
  if (n.summary && n.summary !== activity) return n.summary.replace(/\*\*|`/g, "");
  if (activity) return stepLine(activity);
  if (status === "pending") return "Not started";
  return "";
}

/** Counting and ordering by status, in the order the chips are shown. */
export const STATUS_ORDER = ["waiting", "running", "failed", "pending", "paused", "stopped", "done"] as const;

export function countByStatus(nodes: AgentNode[]): Map<string, AgentNode[]> {
  const out = new Map<string, AgentNode[]>();
  for (const n of nodes) {
    const s = nodeStatus(n);
    if (!out.has(s)) out.set(s, []);
    out.get(s)!.push(n);
  }
  return out;
}

export interface TreeModel {
  byId: Map<ID, AgentNode>;
  parent: Map<ID, ID | null>;
  children: Map<ID, ID[]>;
  roots: ID[];
  depth: Map<ID, number>;
  /** How many agents sit below each node, at any depth. */
  descendants: Map<ID, number>;
  /** Number of levels: 1 for a lone lead. */
  levels: number;
}

export function buildTree(nodes: AgentNode[]): TreeModel {
  // Oldest first, so siblings keep their place as summaries change.
  const ordered = [...nodes].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const byId = new Map(ordered.map((n) => [n.id, n]));
  const parent = new Map<ID, ID | null>();
  const children = new Map<ID, ID[]>(ordered.map((n) => [n.id, []]));
  const depth = new Map<ID, number>();
  const descendants = new Map<ID, number>();
  const roots: ID[] = [];
  let levels = 0;

  for (const n of ordered) {
    const p = n.parent_id && n.parent_id !== n.id && byId.has(n.parent_id) ? n.parent_id : null;
    parent.set(n.id, p);
    if (p) children.get(p)!.push(n.id);
  }
  const walk = (id: ID, d: number): number => {
    depth.set(id, d);
    levels = Math.max(levels, d + 1);
    let count = 0;
    for (const c of children.get(id)!) if (!depth.has(c)) count += 1 + walk(c, d + 1);
    descendants.set(id, count);
    return count;
  };
  // The run's own lead comes first; trees reported from outside follow in the order they appeared.
  const own = (n: AgentNode) => n.source === "docker" || n.source === "platform";
  const top = ordered.filter((n) => parent.get(n.id) === null);
  for (const n of [...top.filter(own), ...top.filter((n) => !own(n))]) (roots.push(n.id), walk(n.id, 0));
  // Anything not reached sits in a parent cycle: show it as a root so no agent disappears.
  for (const n of ordered) {
    if (depth.has(n.id)) continue;
    const p = parent.get(n.id);
    if (p) children.set(p, children.get(p)!.filter((c) => c !== n.id));
    parent.set(n.id, null);
    roots.push(n.id);
    walk(n.id, 0);
  }
  return { byId, parent, children, roots, depth, descendants, levels };
}

/** null = all levels. A node's own choice (the chevron) wins over the depth setting. */
export type DepthLimit = number | null;
export type Overrides = Record<ID, boolean>;

export function isExpanded(tree: TreeModel, id: ID, limit: DepthLimit, overrides: Overrides): boolean {
  if (id in overrides) return overrides[id];
  return limit === null || (tree.depth.get(id) ?? 0) + 1 < limit;
}

/** The ids on screen, parents before children. */
export function visibleIds(tree: TreeModel, limit: DepthLimit, overrides: Overrides): ID[] {
  const out: ID[] = [];
  const walk = (id: ID) => {
    out.push(id);
    if (isExpanded(tree, id, limit, overrides)) tree.children.get(id)!.forEach(walk);
  };
  tree.roots.forEach(walk);
  return out;
}

/** The overrides that open every ancestor of `id`, so the node is on screen. */
export function reveal(tree: TreeModel, id: ID, limit: DepthLimit, overrides: Overrides): Overrides {
  let next = overrides;
  for (let p = tree.parent.get(id) ?? null; p; p = tree.parent.get(p) ?? null) {
    if (!isExpanded(tree, p, limit, next)) next = { ...next, [p]: true };
  }
  return next;
}

/** The chain from the root down to `id`. */
export function ancestry(tree: TreeModel, id: ID): AgentNode[] {
  const out: AgentNode[] = [];
  for (let p: ID | null = id; p; p = tree.parent.get(p) ?? null) {
    const n = tree.byId.get(p);
    if (n) out.unshift(n);
  }
  return out;
}

export interface Placed {
  x: number;
  y: number;
}

/**
 * Left-to-right tidy layout of the visible nodes; positions are top-left corners.
 * Siblings stay in the order they were started and a new agent is added below its siblings, so a tree that
 * grows live never reshuffles what is already on screen. (dagre reorders siblings to reduce crossings, which a
 * tree does not have, so it is not used here.)
 */
export function layoutTree(tree: TreeModel, visible: ID[], scale = 1): Map<ID, Placed> {
  const w = NODE_WIDTH * scale;
  const h = NODE_HEIGHT * scale;
  const shown = new Set(visible);
  const out = new Map<ID, Placed>();
  let cursor = 0;
  const place = (id: ID, depth: number): number => {
    const kids = tree.children.get(id)!.filter((c) => shown.has(c) && !out.has(c));
    out.set(id, { x: depth * (w + RANK_GAP * scale), y: 0 }); // claimed before the children, against cycles
    let y: number;
    if (kids.length === 0) {
      y = cursor;
      cursor += h + SIBLING_GAP * scale;
    } else {
      const ys = kids.map((c) => place(c, depth + 1));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    }
    out.get(id)!.y = y;
    return y;
  };
  for (const root of tree.roots) {
    if (!shown.has(root)) continue;
    place(root, 0);
    cursor += ROOT_GAP * scale;
  }
  return out;
}
