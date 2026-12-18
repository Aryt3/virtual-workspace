import { Bot } from "lucide-react";
import { Link } from "react-router-dom";
import { hasQuestion, waitingLabel } from "@/lib/run-status";
import type { AgentNode, Run, User } from "@/api/types";
import { EmptyState, formatDuration, NeedsYouBadge, nodeStatus, StatusDot, statusInfo, UserAvatar, type StatusTone } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";

export interface RunCard {
  run: Run;
  /** This run's agents. */
  nodes: AgentNode[];
  /** The task's title, once the board is loaded. */
  title: string | null;
  /** One of my pending decisions comes from this run. */
  needsMe: boolean;
  /** Active agents (`activeAgents`): running or waiting on a person right now. */
  working: number;
}

/** A card per active run: who is on it, the lead's current line, and a strip with one mark per agent. */
export function AgentsAtWork({ cards, loading, failed, users, hasProject }: { cards: RunCard[]; loading: boolean; failed: boolean; users: User[]; hasProject: boolean }) {
  if (loading)
    return (
      <div className="flex flex-col gap-2" aria-busy>
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  if (failed || cards.length === 0)
    return (
      <div className="rounded-lg border">
        {failed ? (
          <EmptyState icon={Bot} title="Could not load the agents" description="Check your connection and try again." />
        ) : (
          <EmptyState
            icon={Bot}
            title="No agents at work"
            description="Open a task and deploy agents to see them here."
            action={
              hasProject && (
                <Button variant="outline" asChild>
                  <Link to="/board">Open the board</Link>
                </Button>
              )
            }
          />
        )}
      </div>
    );
  const people = new Map(users.map((u) => [u.id, u]));
  return (
    <div className="flex flex-col gap-2">
      {cards.map((c) => (
        <RunCardView key={c.run.id} card={c} people={people} />
      ))}
    </div>
  );
}

const ORDER: StatusTone[] = ["attention", "running", "failed", "paused", "pending", "done"];
const TONE_BAR: Record<StatusTone, string> = {
  running: "bg-status-running",
  attention: "bg-status-attention",
  done: "bg-status-done",
  failed: "bg-status-failed",
  pending: "bg-border-strong",
  paused: "bg-status-paused",
};
const TONE_WORD: Record<StatusTone, string> = {
  running: "running",
  attention: "waiting",
  done: "done",
  failed: "failed",
  pending: "queued",
  paused: "paused",
};

function RunCardView({ card, people }: { card: RunCard; people: Map<string, User> }) {
  const me = useMe();
  const { run, nodes, needsMe } = card;
  const lead = nodes.find((n) => n.id === run.root_node_id) ?? nodes.find((n) => !n.parent_id) ?? null;
  const tones = nodes.map((n) => statusInfo(nodeStatus(n)).tone);
  const counts = ORDER.map((tone) => [tone, tones.filter((t) => t === tone).length] as const).filter(([, n]) => n > 0);
  const summary = counts.map(([tone, n]) => `${n} ${TONE_WORD[tone]}`).join(", ");
  const failed = tones.filter((t) => t === "failed").length;
  // The same count as the header and the sidebar: active agents, then how many the run has in all.
  const total = run.agent_count ?? nodes.length;
  const short = [
    card.working > 0 ? `${card.working} ${card.working === 1 ? "agent" : "agents"} active` : statusInfo(run.status).label,
    total > card.working ? `${total} in all` : null,
    failed ? `${failed} failed` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const waiting = needsMe || hasQuestion(run);
  const question = nodes.find((n) => nodeStatus(n) === "waiting");
  const label = needsMe ? "Needs you" : question ? waitingLabel(question, [], people, me.id) : "Needs input";
  const line = run.status === "failed" ? run.error : lead?.summary || lead?.goal;

  return (
    <Link
      to={`/tasks/${run.task_id}`}
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-card p-3 outline-none transition-colors hover:border-border-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      <div className="flex items-center gap-2">
        <StatusDot status={waiting ? "waiting" : run.status} label={waiting ? label : undefined} />
        <p className="type-title min-w-0 flex-1 truncate">{card.title ?? "Task"}</p>
        {waiting && <NeedsYouBadge label={label} className="max-w-[45%] overflow-hidden" />}
        <UserAvatar user={people.get(run.user_id)} size={20} />
      </div>
      <p className="type-small line-clamp-2 min-h-5 text-foreground-secondary">{line || (run.status === "starting" ? "Starting the container." : "Getting to work.")}</p>
      <div className="flex h-4 items-center gap-2">
        {tones.length > 0 && (
          <span role="img" aria-label={summary} title={summary} className="flex max-w-[40%] shrink-0 items-center gap-0.5 overflow-hidden">
            {[...tones].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map((tone, i) => (
              <span key={i} className={cn("h-3 w-1 rounded-full", TONE_BAR[tone])} />
            ))}
          </span>
        )}
        <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">{short}</span>
        <time dateTime={run.created_at} className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
          {formatDuration(run.created_at)}
        </time>
      </div>
    </Link>
  );
}
