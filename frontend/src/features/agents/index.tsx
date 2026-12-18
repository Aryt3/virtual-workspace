import { useQuery } from "@tanstack/react-query";
import { Bot, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { agentsInRuns, isActiveRun, keys, useInbox, useUserMap } from "@/api/hooks";
import type { Run } from "@/api/types";
import { Digits, EmptyState, formatDateTime, PageHeader, SegmentedControl, StatusDot, statusInfo, UserLabel } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RunChip } from "@/features/task/Header";
import { STATUS_ORDER } from "@/features/task/tree";
import { hasQuestion, needsViewer } from "@/lib/run-status";
import { cn } from "@/lib/utils";
import { useCurrentProject, useMe } from "@/session";

const previewUrl = (run: Run) => run.preview_live && run.preview_url && !run.preview_url.startsWith("data:") ? run.preview_url : null;

/** Every run in the project: which task, who deployed it, where it stands, how many agents, since when. */
export function AgentsPage() {
  const me = useMe();
  const nav = useNavigate();
  const inbox = useInbox(me.id);
  const { project } = useCurrentProject();
  const users = useUserMap();
  const [filter, setFilter] = useState<"all" | "active">("all");

  const runs = useQuery({ queryKey: keys.history(project?.id ?? ""), queryFn: () => api.runs(undefined, false, project!.id), enabled: !!project });
  // The sidebar loads the project's tasks under the same key, so this is usually already there.
  const tasks = useQuery({ queryKey: keys.tasks(project?.id ?? ""), queryFn: () => api.tasks(project!.id), enabled: !!project });
  const taskById = new Map((tasks.data ?? []).map((t) => [t.id, t]));

  const inProject = (r: Run) => (r.project_id ? r.project_id === project?.id : taskById.has(r.task_id));
  const projectRuns = (runs.data ?? []).filter(inProject);
  const order = (r: Run) => (hasQuestion(r) || needsViewer(r, inbox.data ?? []) ? 0 : isActiveRun(r) ? 1 : 2);
  const sorted = [...projectRuns].sort((a, b) => order(a) - order(b) || b.created_at.localeCompare(a.created_at));
  const shown = filter === "active" ? sorted.filter(isActiveRun) : sorted;
  const hasPreview = shown.some(previewUrl);

  if (runs.isLoading || !project)
    return (
      <div className="grid gap-4 p-6" aria-busy>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (runs.isError) return <EmptyState icon={Bot} title="Could not load the runs" description="Check your connection and try again." />;
  if (projectRuns.length === 0)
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
    <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-6">
      <PageHeader title="Agents" description={agentsInRuns(projectRuns) || "Nothing is running right now."}>
        <SegmentedControl
          value={filter}
          onChange={setFilter}
          aria-label="Which runs to show"
          options={[
            { value: "all", label: "All" },
            { value: "active", label: "Active" },
          ]}
        />
      </PageHeader>

      <div className="@container overflow-hidden rounded-lg border">
        <Table aria-label="Project runs" className="text-13 @max-[54rem]:block">
          <TableHeader className="@max-[54rem]:sr-only">
            <TableRow className="bg-subtle hover:bg-subtle [&>th]:h-9 [&>th]:text-xs [&>th]:text-muted-foreground">
              <TableHead className="w-[34%] pl-4">Task</TableHead>
              <TableHead className="w-[18%]">Owner</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Agents</TableHead>
              <TableHead className="pr-4 text-right">Started</TableHead>
              {hasPreview && <TableHead className="w-10 pr-4"><span className="sr-only">Preview</span></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody className="@max-[54rem]:block">
            {shown.map((r) => {
              const task = taskById.get(r.task_id);
              const owner = users.get(r.user_id);
              const mine = needsViewer(r, inbox.data ?? []);
              const waiting = hasQuestion(r) || mine;
              const preview = previewUrl(r);
              const to = isActiveRun(r) ? `/tasks/${r.task_id}` : `/tasks/${r.task_id}/runs/${r.id}`;
              return (
                <TableRow
                  key={r.id}
                  onClick={() => nav(to)}
                  className={cn(
                    "cursor-pointer @min-[54rem]:h-9 @min-[54rem]:[&>td]:py-1",
                    "@max-[54rem]:grid @max-[54rem]:grid-cols-[minmax(0,1fr)_auto] @max-[54rem]:items-center @max-[54rem]:gap-x-3 @max-[54rem]:gap-y-2 @max-[54rem]:p-3 @max-[54rem]:[&>td]:p-0",
                    waiting ? "bg-status-attention-subtle/50 hover:bg-status-attention-subtle" : "hover:bg-accent focus-within:bg-accent",
                  )}
                >
                  <TableCell className={cn("col-start-1 col-end-3 row-start-1 pl-4 @min-[54rem]:max-w-0", preview && "@max-[54rem]:pr-8!")}>
                    <Link
                      to={to}
                      title={task?.title}
                      aria-label={`${task?.title ?? "Task"}, ${waiting ? mine ? "Needs you" : "Needs input" : statusInfo(r.status).label}, ${formatDateTime(r.created_at)}`}
                      onClick={(e) => e.stopPropagation()}
                      className="type-title line-clamp-2 rounded-sm whitespace-normal outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {task?.title ?? "Task"}
                    </Link>
                  </TableCell>
                  <TableCell className="col-start-1 row-start-2 @min-[54rem]:max-w-0" title={owner?.name}>
                    <UserLabel user={owner ?? null} className="w-full align-middle text-foreground-secondary [&>span:last-child]:font-normal [&>span:last-child]:whitespace-normal [&>span:last-child]:[overflow-wrap:anywhere]" />
                  </TableCell>
                  <TableCell className="col-start-1 row-start-3 @max-[35rem]:col-end-3">
                    <RunChip run={r} waiting={waiting ? mine ? "Needs you" : "Needs input" : undefined} />
                  </TableCell>
                  <TableCell className="col-start-2 row-start-3 justify-self-end @max-[35rem]:col-start-1 @max-[35rem]:col-end-3 @max-[35rem]:row-start-4 @max-[35rem]:justify-self-start">
                    <AgentCount run={r} />
                  </TableCell>
                  <TableCell className="col-start-2 row-start-2 pr-4 text-right">
                    <time dateTime={r.created_at} className="text-xs text-foreground-secondary">
                      <Digits>{formatDateTime(r.created_at)}</Digits>
                    </time>
                  </TableCell>
                  {hasPreview && <TableCell className="col-start-2 row-start-1 justify-self-end pr-4">
                    {preview && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-sm" asChild>
                            <a href={preview} target="_blank" rel="noreferrer" aria-label="Open the preview" onClick={(e) => e.stopPropagation()}>
                              <ExternalLink strokeWidth={1.5} />
                            </a>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Open the preview</TooltipContent>
                      </Tooltip>
                    )}
                  </TableCell>}
                </TableRow>
              );
            })}
            {shown.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={hasPreview ? 6 : 5} className="h-24 text-center text-muted-foreground">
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
function AgentCount({ run }: { run: Run }) {
  const counts = run.agent_counts ?? {};
  const present = STATUS_ORDER.filter((s) => counts[s]);
  return (
    <span className="flex items-center gap-3">
      <span className="w-5 font-medium tabular-nums">{run.agent_count ?? 0}</span>
      {present.length > 0 && (
        <span role="img" className="flex flex-wrap items-center gap-2.5 text-foreground-secondary" aria-label={present.map((s) => `${counts[s]} ${statusInfo(s).label.toLowerCase()}`).join(", ")}>
          {present.map((s) => (
            <span key={s} className="flex items-center gap-1 tabular-nums" aria-hidden>
              <StatusDot status={s} pulse={false} />
              {counts[s]}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
