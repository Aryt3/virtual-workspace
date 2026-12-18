import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { isActiveRun, keys, useActiveRuns, useApplyTask, useUsers } from "@/api/hooks";
import type { AgentNode, ID, PaKind, TreeResponse, User } from "@/api/types";
import { dayKey, EmptyState, formatHours, formatTime, PageActions, PageHeader, SourceIcon, StatusDot, UserAvatar, zoneLabel } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PA_KINDS } from "@/features/auth/Setup";
import { useLive } from "@/live/useLive";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";

const PA_SOURCE: Record<PaKind, string> = { builtin: "pa", dots: "dots", grok: "grok" };
const paLabel = (kind: PaKind) => PA_KINDS.find((k) => k.value === kind)?.label ?? kind;
const treeKey = (taskId: ID) => ["team", "tree", taskId] as const;

/** Minutes since midnight on the clock of `tz`, read from the one formatter. */
function clockMinutes(now: number, tz: string): number {
  const [h, m] = formatTime(now, tz).split(":").map(Number);
  return h * 60 + m;
}
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** /team: who is on the project, what they are good at, when they work, and what is on their plate right now. */
export function TeamPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { project } = useCurrentProject();
  const pid = project?.id;
  const users = useUsers();
  const runs = useActiveRuns();
  const tasks = useQuery({ queryKey: keys.tasks(pid ?? ""), queryFn: () => api.tasks(pid!), enabled: !!pid, staleTime: 0 });
  const applyTask = useApplyTask();

  // Agents at work, per person: the live agents in the tree of each of their active runs.
  const active = useMemo(() => (runs.data ?? []).filter((r) => isActiveRun(r) && (!pid || !r.project_id || r.project_id === pid)), [runs.data, pid]);
  const trees = useQueries({
    queries: active.map((r) => ({ queryKey: treeKey(r.task_id), queryFn: () => api.tree(r.task_id), staleTime: 0 })),
  });
  useLive([pid && `project:${pid}`], (e) => {
    if ((e.type === "task.created" || e.type === "task.updated") && e.data.project_id === pid) applyTask(e.data);
    if (e.type === "task.deleted" && e.data.project_id === pid) applyTask(e.data, true);
    if (e.type === "agent_node.upserted" && e.data.task_id) {
      const node: AgentNode = e.data;
      qc.setQueryData<TreeResponse>(treeKey(node.task_id!), (t) => (t ? { nodes: [...t.nodes.filter((n) => n.id !== node.id), node] } : t));
    }
  });

  const agentsOf = useMemo(() => {
    const map = new Map<ID, number>();
    active.forEach((run, i) => {
      const nodes = trees[i]?.data?.nodes;
      // Until the tree has loaded, the run itself counts as one agent at work.
      const count = nodes ? nodes.filter((n) => n.status === "running" || n.status === "waiting").length : 1;
      map.set(run.user_id, (map.get(run.user_id) ?? 0) + count);
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trees.map((t) => t.dataUpdatedAt).join(",")]);

  const openTasksOf = useMemo(() => {
    const map = new Map<ID, number>();
    for (const t of tasks.data ?? []) if (t.assignee_id && t.status !== "done") map.set(t.assignee_id, (map.get(t.assignee_id) ?? 0) + 1);
    return map;
  }, [tasks.data]);

  const people = useMemo(() => {
    const list = [...(users.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    return [...list.filter((u) => u.id === me.id), ...list.filter((u) => u.id !== me.id)];
  }, [users.data, me.id]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  if (users.isError) return <EmptyState icon={Users} title="The team could not be loaded" description="Check your connection and try again." action={<Button onClick={() => users.refetch()}>Try again</Button>} />;

  return (
    <div className="flex flex-col gap-4 p-6">
      <PageActions>
        <Button variant="outline" asChild>
          <Link to="/calendar?view=team">
            <CalendarDays strokeWidth={1.5} />
            Team calendar
          </Link>
        </Button>
      </PageActions>
      <PageHeader title="Team" description={users.data ? `${people.length} ${people.length === 1 ? "person" : "people"}${project ? ` on ${project.name}` : ""}` : undefined} />

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <Th className="w-[24%] pl-3">Person</Th>
              <Th>Expertise</Th>
              <Th>Hours</Th>
              <Th>Local time</Th>
              <Th>Assistant</Th>
              <Th className="text-right">Open tasks</Th>
              <Th className="pr-3 text-right">Running agents</Th>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!users.data
              ? Array.from({ length: 4 }, (_, i) => (
                  <TableRow key={i} className="hover:bg-transparent">
                    <TableCell colSpan={7} className="h-9 px-3 py-0">
                      <Skeleton className="h-4 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              : people.map((u) => <PersonRow key={u.id} person={u} isMe={u.id === me.id} now={now} openTasks={tasks.data ? (openTasksOf.get(u.id) ?? 0) : null} agents={runs.data ? (agentsOf.get(u.id) ?? 0) : null} />)}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function Th({ className, children }: { className?: string; children: React.ReactNode }) {
  return <TableHead className={cn("h-9 text-xs font-medium text-muted-foreground", className)}>{children}</TableHead>;
}

function PersonRow({ person, isMe, now, openTasks, agents }: { person: User; isMe: boolean; now: number; openTasks: number | null; agents: number | null }) {
  const minutes = clockMinutes(now, person.timezone);
  const weekday = new Date(`${dayKey(now, person.timezone)}T00:00:00Z`).getUTCDay();
  const working = minutes >= toMinutes(person.work_start) && minutes < toMinutes(person.work_end) && weekday !== 0 && weekday !== 6;
  const shown = person.expertise.slice(0, 3);
  const rest = person.expertise.slice(3);

  return (
    <TableRow className="h-9 text-13">
      <TableCell className="py-0 pl-3">
        <div className="flex min-w-0 items-center gap-2">
          <UserAvatar user={person} size={20} />
          <span className="truncate font-medium">{person.name}</span>
          {isMe && <span className="type-meta rounded-md bg-muted px-1.5 text-muted-foreground">You</span>}
        </div>
      </TableCell>
      <TableCell className="py-0">
        <div className="flex items-center gap-1">
          {shown.map((x) => (
            <span key={x} className="type-meta inline-flex h-5 items-center rounded-md border px-1.5 text-foreground-secondary">
              {x}
            </span>
          ))}
          {rest.length > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="type-meta text-muted-foreground">+{rest.length}</span>
              </TooltipTrigger>
              <TooltipContent>{rest.join(", ")}</TooltipContent>
            </Tooltip>
          )}
          {person.expertise.length === 0 && <span className="text-placeholder">None yet</span>}
        </div>
      </TableCell>
      <TableCell className="py-0">
        <span className="font-mono text-foreground-secondary">{formatHours(person.work_start, person.work_end)}</span> <span className="text-muted-foreground">{zoneLabel(person.timezone)}</span>
      </TableCell>
      <TableCell className="py-0">
        <span className="inline-flex items-center gap-1.5">
          <time className="font-mono text-foreground-secondary">{formatTime(now, person.timezone)}</time>
          <span className={cn("text-xs", working ? "text-foreground-secondary" : "text-placeholder")}>{working ? "at work" : "off"}</span>
        </span>
      </TableCell>
      <TableCell className="py-0">
        <span className="inline-flex items-center gap-1.5 text-foreground-secondary">
          <SourceIcon source={PA_SOURCE[person.pa_kind] ?? "pa"} tooltip={false} />
          {paLabel(person.pa_kind)}
        </span>
      </TableCell>
      <TableCell className="py-0 text-right font-mono">{openTasks === null ? "" : openTasks > 0 ? openTasks : <span className="text-placeholder">–</span>}</TableCell>
      <TableCell className="py-0 pr-3 text-right font-mono">
        {agents === null ? (
          ""
        ) : agents > 0 ? (
          <span className="inline-flex items-center justify-end gap-1.5">
            <StatusDot status="running" label={`${agents} running`} />
            {agents}
          </span>
        ) : (
          <span className="text-placeholder">–</span>
        )}
      </TableCell>
    </TableRow>
  );
}
