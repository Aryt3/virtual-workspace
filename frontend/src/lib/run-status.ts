import type { AgentNode, Decision, ID, Run } from "@/api/types";

/** Task and share streams also carry events about earlier attempts. */
export function latestAttempt(current: Run | null, next: Run): Run {
  if (!current) return next;
  if (current.id !== next.id) return current.created_at >= next.created_at ? current : next;
  return current.updated_at && next.updated_at && current.updated_at > next.updated_at ? current : next;
}

/** Pausing affects managed agents, not independent outside reporters. */
export function finishingStep(run: Run | null | undefined, nodes: AgentNode[]) {
  return run?.status === "paused" && nodes.some((n) =>
    n.status === "running" && (n.id === run.root_node_id || (n.source === "docker" && n.meta.run_id === run.id)),
  );
}

/** The inbox belongs to the viewer. A task may have several attempts; prefer the exact run. */
export function needsViewer(run: Run, inbox: Decision[]) {
  return !["done", "failed", "stopped"].includes(run.status) && inbox.some(({ status, kind, context }) =>
    status === "pending" && kind === "agent_blocked" &&
    (context.run_id ? context.run_id === run.id : context.task_id === run.task_id),
  );
}

export function hasQuestion(run: Run) {
  return run.status === "waiting" || (["running", "paused", "starting"].includes(run.status) && !!run.agent_counts?.waiting);
}

export function questionFor(agent: AgentNode, inbox: Decision[]) {
  const { decision_id, run_id, asked_user_id } = agent.meta ?? {};
  return inbox.find((d) =>
    d.status === "pending" && d.kind === "agent_blocked" &&
    (!asked_user_id || d.user_id === asked_user_id) &&
    (!run_id || !d.context.run_id || d.context.run_id === run_id) &&
    (decision_id ? d.id === decision_id : d.context.node_id === agent.id),
  );
}

export function waitingLabel(agent: AgentNode, inbox: Decision[], people: Map<ID, { name: string }>, viewerId?: ID) {
  if (!viewerId) return "Needs input";
  if (questionFor(agent, inbox)?.user_id === viewerId) return "Needs you";
  const asked = agent.meta?.asked_user_id;
  const name = typeof asked === "string" && asked !== viewerId && people.get(asked)?.name.trim().split(/\s+/)[0];
  return name ? `Waiting for ${name}` : "Needs input";
}
