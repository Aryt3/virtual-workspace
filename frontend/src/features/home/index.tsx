import { useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "@/api/client";
import { keys, useActiveRuns, useInbox, useUsers } from "@/api/hooks";
import type { AgentNode, Run } from "@/api/types";
import { formatDate, PageHeader, StatusDot, UserAvatarGroup } from "@/components/app";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";
import { AgentsAtWork, type RunCard } from "./AgentsAtWork";
import { useHomeLive, useMemory, useMyCalendar, useMyMeetings, useNow } from "./data";
import { ManagerMemory } from "./ManagerMemory";
import { NeedsYou } from "./NeedsYou";
import { Today, todayCount } from "./Today";

/** Today: what is waiting on me, what the agents are doing, and my day. Meant to be read in ten seconds. */
export function HomePage() {
  const me = useMe();
  const { project } = useCurrentProject();
  const now = useNow();
  useHomeLive(me.id, project?.id);

  const users = useUsers();
  const inbox = useInbox(me.id); // kept live by the shell
  const runs = useActiveRuns(); // kept live by the shell
  const tasks = useQuery({ queryKey: keys.tasks(project?.id ?? ""), queryFn: () => api.tasks(project!.id), enabled: !!project });
  const calendar = useMyCalendar(me.id, now);
  const meetings = useMyMeetings(me.id);
  const memory = useMemory(project?.id);

  const decisions = inbox.data ?? [];
  const active = (runs.data ?? []).filter((r) => !project || !r.project_id || r.project_id === project.id);
  const trees = useQueries({
    queries: active.map((r) => ({ queryKey: keys.tree(r.task_id), queryFn: () => api.tree(r.task_id), retry: false })),
  });
  const asking = new Set(decisions.flatMap((d) => [d.context.run_id, d.context.task_id]).filter(Boolean));
  const cards: RunCard[] = active
    .map((run, i) => {
      const nodes = runNodes(run, trees[i]?.data?.nodes ?? []);
      return {
        run,
        nodes,
        title: tasks.data?.find((t) => t.id === run.task_id)?.title ?? null,
        needsMe: asking.has(run.id) || asking.has(run.task_id),
        working: working(run, nodes),
      };
    })
    // What needs me first, then my own runs, then the newest.
    .sort((a, b) => Number(b.needsMe) - Number(a.needsMe) || Number(b.run.user_id === me.id) - Number(a.run.user_id === me.id) || b.run.created_at.localeCompare(a.run.created_at));
  const agentCount = cards.reduce((sum, c) => sum + c.working, 0);

  const team = users.data ?? [];
  const events = calendar.data ?? [];
  const myMeetings = meetings.data ?? [];

  return (
    <div className="flex min-h-full flex-col gap-6 p-6">
      <PageHeader title={project?.name ?? "Today"} description={[project ? project.client || "Internal" : null, formatDate(now)].filter(Boolean).join(" · ")}>
        <UserAvatarGroup users={[me, ...team.filter((u) => u.id !== me.id)]} size={24} max={6} />
        <span className="ml-2 flex items-center gap-2 text-13 text-foreground-secondary">
          {agentCount > 0 ? <StatusDot status="running" /> : <span className="size-2 rounded-full bg-status-pending" aria-hidden />}
          <span className="tabular-nums">{agentCount === 0 ? "No agents running" : `${agentCount} ${agentCount === 1 ? "agent" : "agents"} running`}</span>
        </span>
      </PageHeader>

      <div className="grid flex-1 grid-cols-3 items-start gap-6">
        <Column count={inbox.isLoading ? null : decisions.length} title="Needs you" attention={decisions.length > 0}>
          <NeedsYou decisions={decisions} loading={inbox.isLoading} failed={inbox.isError} tasks={tasks.data ?? []} meetings={myMeetings} />
        </Column>
        <Column count={runs.isLoading ? null : agentCount} title="Agents at work">
          <AgentsAtWork cards={cards} loading={runs.isLoading} failed={runs.isError} users={team} hasProject={!!project} />
        </Column>
        <Column count={calendar.isLoading ? null : todayCount(events, myMeetings, now)} title="Today">
          <Today events={events} meetings={myMeetings} now={now} loading={calendar.isLoading || meetings.isLoading} users={team} />
          <ManagerMemory entries={memory.data ?? []} loading={memory.isLoading && !!project} hasProject={!!project} />
        </Column>
      </div>
    </div>
  );
}

/** A Home column: the headline number, then what it counts. */
function Column({ count, title, attention, children }: { count: number | null; title: string; attention?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3">
      <header className="flex h-8 items-baseline gap-2">
        <span className={cn("type-display", attention ? "text-status-attention-text" : count ? "text-foreground" : "text-placeholder")}>{count ?? "–"}</span>
        <h2 className="type-section">{title}</h2>
      </header>
      {children}
    </section>
  );
}

/** A task's tree can hold earlier runs' agents: keep the ones of this run (container agents carry `meta.run_id`). */
function runNodes(run: Run, nodes: AgentNode[]): AgentNode[] {
  return nodes.filter((n) => !n.meta?.run_id || n.meta.run_id === run.id);
}

function working(run: Run, nodes: AgentNode[]): number {
  if (run.status === "paused") return 0;
  const busy = nodes.filter((n) => n.status === "running" || n.status === "waiting").length;
  return Math.max(busy, run.status === "starting" || run.status === "running" ? 1 : 0);
}
