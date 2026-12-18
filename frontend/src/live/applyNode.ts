import type { QueryClient } from "@tanstack/react-query";
import { keys } from "../api/hooks";
import type { AgentNode, TreeResponse } from "../api/types";

/** Merge a live `agent_node.upserted` into the cached tree of its task, if that tree is loaded. */
export function applyNode(qc: QueryClient, node: AgentNode) {
  if (!node.task_id) return;
  qc.setQueryData<TreeResponse>(keys.tree(node.task_id), (t) => {
    if (!t) return t;
    const i = t.nodes.findIndex((n) => n.id === node.id);
    const nodes = t.nodes.slice();
    if (i >= 0) nodes[i] = { ...nodes[i], ...node };
    else nodes.push(node);
    return { nodes };
  });
}
