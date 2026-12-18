import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { isActiveRun, keys, useUserMap } from "@/api/hooks";
import type { AgentNode, ID, Run } from "@/api/types";
import { EmptyState, formatDateTime, nodeStatus, PageHeader, StatusDot, statusInfo, UserLabel } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RunChip } from "@/features/task/Header";
import { STATUS_ORDER } from "@/features/task/tree";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";
import { useCurrentProject, useMe } from "@/session";

/** Every run, finished ones included. The shell's list (keys.projectRuns) holds only the active ones. */
const ALL_RUNS = ["runs", "history"] as const;

/** Every run in the project: which task, who deployed it, where it stands, how many agents, since when. */
export function AgentsPage() {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { project } = useCurrentProject();
  const users = useUserMap();
  const [filter, setFilter] = useState<"all" | "active">("all");

  const runs = useQuery({ queryKey: ALL_RUNS, queryFn: () => api.runs(undefined, false) });
  // The sidebar loads the project's tasks under the same key, so this is usually already there.
  const tasks = useQuery({ queryKey: keys.tasks(project?.id ?? ""), queryFn: () => api.tasks(project!.id), enabled: !!project });
  const taskById = new Map((tasks.data ?? []).map((t) => [t.id, t]));

  const inProject = (r: Run) => (r.project_id ? r.project_id === project?.id : taskById.has(r.task_id));
  const mine = (runs.data ?? []).filter(inProject);
  const order = (r: Run) => (r.status === "waiting" ? 0 : isActiveRun(r) ? 1 : 2);
  const sorted = [...mine].sort((a, b) => order(a) - order(b) || b.created_at.localeCompare(a.created_at));
  const shown = filter === "active" ? sorted.filter(isActiveRun) : sorted;
  const activeCount = mine.filter(isActiveRun).length;

  // Agent counts come from each task's tree (there is no count on a run). One request per task, shared with the task view.
  const taskIds = [...new Set(mine.map((r) => r.task_id))];
  const trees = useQueries({
    queries: taskIds.map((id) => ({ queryKey: keys.tree(id), queryFn: () => api.tree(id), retry: false })),
  });
  const nodesByTask = new Map(taskIds.map((id, i) => [id, trees[i]?.data?.nodes]));
  const latestRun = new Map<ID, ID>(); // task → its newest run, which also owns agents reported from outside
  for (const r of [...mine].sort((a, b) => a.created_at.localeCompare(b.created_at))) latestRun.set(r.task_id, r.id);
  const agentsOf = (r: Run): AgentNode[] | undefined =>
    nodesByTask.get(r.task_id)?.filter((n) => {
      const runId = n.meta?.run_id as string | undefined;
      return runId ? runId === r.id : latestRun.get(r.task_id) === r.id;
    });

  useLive([project && `project:${project.id}`], (e) => {
    if (e.type === "run.updated") {
      qc.setQueryData<Run[]>(ALL_RUNS, (l) => (l ? [e.data, ...l.filter((r) => r.id !== e.data.id)] : l));
    }
    if (e.type === "agent_node.upserted") applyNode(qc, e.data);
  });

  if (runs.isLoading || !project)
    return (
      <div className="grid gap-4 p-6" aria-busy>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (runs.isError) return <EmptyState icon={Bot} title="Could not load the runs" description="Check your connection and try again." />;
  if (mine.length === 0)
    return (
      <EmptyState
        icon={Bot}
        title="No agents have run yet"
        description="Open a task and deploy agents. Every run in this project is listed here."
        action={
          <Button asChild>
            <Link to="/board">Open the board</Link>
          </Button>
        }
      />
    );

  return (
    <div className="grid gap-4 p-6">
      <PageHeader title="Agents" description={activeCount === 0 ? "Nothing is running right now." : activeCount === 1 ? "1 run is active." : `${activeCount} runs are active.`}>
        <ToggleGroup type="single" variant="outline" value={filter} onValueChange={(v) => v && setFilter(v as "all" | "active")} aria-label="Which runs to show">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="active">Active</ToggleGroupItem>
        </ToggleGroup>
      </PageHeader>

      <div className="overflow-hidden rounded-lg border">
        <Table className="text-13">
          <TableHeader>
            <TableRow className="bg-subtle hover:bg-subtle">
              <TableHead className="h-9 pl-4 text-13 text-muted-foreground">Task</TableHead>
              <TableHead className="h-9 text-13 text-muted-foreground">Owner</TableHead>
              <TableHead className="h-9 text-13 text-muted-foreground">Status</TableHead>
              <TableHead className="h-9 text-13 text-muted-foreground">Agents</TableHead>
              <TableHead className="h-9 text-13 text-muted-foreground">Started</TableHead>
              <TableHead className="h-9 w-10 pr-4">
                <span className="sr-only">Preview</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((r) => {
              const task = taskById.get(r.task_id);
              const owner = users.get(r.user_id);
              return (
                <TableRow key={r.id} className="h-9 cursor-pointer hover:bg-accent" onClick={() => nav(`/tasks/${r.task_id}`)}>
                  <TableCell className="max-w-0 w-2/5 py-0 pl-4">
                    <Link to={`/tasks/${r.task_id}`} onClick={(e) => e.stopPropagation()} className="block truncate text-sm font-medium outline-none hover:underline focus-visible:underline">
                      {task?.title ?? "Task"}
                    </Link>
                  </TableCell>
                  <TableCell className="py-0">
                    <UserLabel user={owner ?? null} className="[&>span:last-child]:font-normal" />
                  </TableCell>
                  <TableCell className="py-0">
                    <RunChip run={r} askedName={r.user_id === me.id ? undefined : (owner?.name.split(" ")[0] ?? "")} />
                  </TableCell>
                  <TableCell className="py-0">
                    <AgentCount agents={agentsOf(r)} />
                  </TableCell>
                  <TableCell className="py-0">
                    <time dateTime={r.created_at} className="font-mono text-foreground-secondary">
                      {formatDateTime(r.created_at)}
                    </time>
                  </TableCell>
                  <TableCell className="py-0 pr-4">
                    {r.preview_url && !r.preview_url.startsWith("data:") && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-sm" asChild>
                            <a href={r.preview_url} target="_blank" rel="noreferrer" aria-label="Open the preview" onClick={(e) => e.stopPropagation()}>
                              <ExternalLink strokeWidth={1.5} />
                            </a>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Open the preview</TooltipContent>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {shown.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                  Nothing is running right now.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** "7" and how they stand: one small mark per status that has agents. */
function AgentCount({ agents }: { agents: AgentNode[] | undefined }) {
  if (!agents) return <Skeleton className="h-4 w-10" />;
  const counts = new Map<string, number>();
  for (const a of agents) counts.set(nodeStatus(a), (counts.get(nodeStatus(a)) ?? 0) + 1);
  const present = STATUS_ORDER.filter((s) => counts.has(s));
  return (
    <span className="flex items-center gap-3">
      <span className="w-5 font-medium tabular-nums">{agents.length}</span>
      {present.length > 0 && (
        <span className="flex items-center gap-2.5 text-muted-foreground" aria-label={present.map((s) => `${counts.get(s)} ${statusInfo(s).label.toLowerCase()}`).join(", ")}>
          {present.map((s) => (
            <span key={s} className="flex items-center gap-1 tabular-nums" aria-hidden>
              <StatusDot status={s} pulse={false} />
              {counts.get(s)}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
