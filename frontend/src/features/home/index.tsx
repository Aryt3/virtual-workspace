import { useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "@/api/client";
import { activeAgents, agentsInRuns, keys, useActiveRuns, useInbox, useUsers } from "@/api/hooks";
import type { AgentNode, Run } from "@/api/types";
import { formatDate, PageHeader, StatusDot, UserAvatarGroup } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";
import { needsViewer } from "@/lib/run-status";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";
import { AgentsAtWork, type RunCard } from "./AgentsAtWork";
import { useMemory, useMyCalendar, useMyMeetings, useNow } from "./data";
import { ManagerMemory } from "./ManagerMemory";
import { NeedsYou } from "./NeedsYou";
import { Today, todayCount } from "./Today";

/** Today: what is waiting on me, what the agents are doing, and my day. Meant to be read in ten seconds. */
export function HomePage() {
  const me = useMe();
  const { project, loading: projectLoading } = useCurrentProject();
  const now = useNow();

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
  const cards: RunCard[] = active
    .map((run, i) => {
      const nodes = runNodes(run, trees[i]?.data?.nodes ?? []);
      return {
        run,
        nodes,
        title: tasks.data?.find((t) => t.id === run.task_id)?.title ?? null,
        needsMe: needsViewer(run, decisions),
        working: activeAgents(run),
      };
    })
    // What needs me first, then my own runs, then the newest.
    .sort((a, b) => Number(b.needsMe) - Number(a.needsMe) || Number(b.run.user_id === me.id) - Number(a.run.user_id === me.id) || b.run.created_at.localeCompare(a.run.created_at));
  const agentCount = cards.reduce((sum, c) => sum + c.working, 0);

  const team = users.data ?? [];
  const events = calendar.data ?? [];
  const myMeetings = meetings.data ?? [];

  return (
    <div className="@container flex min-h-full flex-col gap-6 p-4 lg:p-6">
      {/* "Today" is the title only when there really is no project, not while the projects load. */}
      <PageHeader
        className="@max-2xl:flex-col @max-2xl:items-start @max-2xl:gap-2 @max-2xl:[&_h1]:whitespace-normal"
        title={projectLoading ? <Skeleton className="h-7 w-72" aria-label="Loading" /> : (project?.name ?? "Today")}
        description={projectLoading ? <Skeleton className="mt-1.5 h-4 w-40" /> : [project ? project.client || "Internal" : null, formatDate(now)].filter(Boolean).join(" · ")}
      >
        <UserAvatarGroup users={[me, ...team.filter((u) => u.id !== me.id)]} size={24} max={6} />
        <span className="ml-2 flex items-center gap-2 text-13 text-foreground-secondary">
          {runs.isLoading ? (
            <Skeleton className="h-4 w-32" />
          ) : (
            <>
              {agentCount > 0 ? <StatusDot status="running" /> : <span className="size-2 rounded-full bg-status-pending" aria-hidden />}
              <span className="tabular-nums">{agentsInRuns(active) || "No agents at work"}</span>
            </>
          )}
        </span>
      </PageHeader>

      <div className="grid flex-1 grid-cols-1 items-start gap-6 @min-[60rem]:grid-cols-3 @min-[40rem]:@max-[60rem]:grid-cols-2 @min-[40rem]:@max-[60rem]:[&>section:last-child]:col-span-2">
        <Column count={inbox.isLoading ? null : decisions.length} title="Needs you" attention={decisions.length > 0}>
          <NeedsYou decisions={decisions} loading={inbox.isLoading} failed={inbox.isError} tasks={tasks.data ?? []} meetings={myMeetings} />
        </Column>
        <Column count={runs.isLoading ? null : agentCount} title="Agents at work">
          <AgentsAtWork cards={cards} loading={runs.isLoading} failed={runs.isError} users={team} hasProject={!!project} />
        </Column>
        <Column count={calendar.isLoading || meetings.isLoading ? null : todayCount(events, myMeetings, now)} title="Today">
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
        {count === null ? (
          <Skeleton className="h-7 w-5 self-center" aria-label="Loading" />
        ) : (
          <span className={cn("type-display", attention ? "text-status-attention-text" : count ? "text-foreground" : "text-placeholder")}>{count}</span>
        )}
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
