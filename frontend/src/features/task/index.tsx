import { useQuery } from "@tanstack/react-query";
import { Bot, FileQuestion } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "@/api/client";
import { isActiveRun, keys, useInbox, useTask, useUserMap } from "@/api/hooks";
import type { AgentNode, Decision, ID, Run, RunLogEntry, Task } from "@/api/types";
import { EmptyState, nodeStatus, SegmentedControl, useBreadcrumb } from "@/components/app";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Skeleton } from "@/components/ui/skeleton";
import { EditTaskButton } from "@/features/board/TaskDetails";
import { finishingStep, waitingLabel } from "@/lib/run-status";
import { useMe } from "@/session";
import { AgentTree, type AgentTreeHandle } from "./AgentTree";
import { DeployButton, RunControls, TaskHeader } from "./Header";
import { Inspector } from "./Inspector";
import { buildTree, currentRunNodes } from "./tree";
import { useTaskLive } from "./useTaskLive";

export { TaskHeader } from "./Header";
export { useTaskLive } from "./useTaskLive";

/** The task and its agents at work: header with the run's controls, the live tree, the inspector. */
export function TaskPage() {
  const { taskId = "", runId } = useParams();
  const task = useTask(taskId);
  useBreadcrumb(runId
    ? [{ label: "Agents", to: "/agents" }, { label: "Run history" }]
    : [{ label: "Board", to: "/board" }, { label: task.data?.title ?? "Task" }]);

  if (task.data && runId) return <RunHistory key={runId} task={task.data} runId={runId} />;
  if (task.data) return <TaskExecution key={task.data.id} task={task.data} />;
  if (task.isLoading)
    return (
      <div className="flex h-full flex-col" aria-busy>
        <div className="flex h-14 items-center border-b px-6">
          <Skeleton className="h-6 w-80" />
        </div>
        <div className="flex-1 bg-subtle" />
      </div>
    );
  const gone = task.error instanceof ApiError && task.error.status === 404;
  return (
    <EmptyState
      icon={FileQuestion}
      title={gone ? "This task does not exist" : "Could not load this task"}
      description={gone ? "It may have been deleted." : "Check your connection and try again."}
      action={
        <Button variant="outline" asChild>
          <Link to="/board">Back to the board</Link>
        </Button>
      }
    />
  );
}

/** Past attempts must never fall through to the latest run or inherit its controls. */
function RunHistory({ task, runId }: { task: Task; runId: ID }) {
  const people = useUserMap();
  const run = useQuery({ queryKey: keys.run(runId), queryFn: () => api.run(runId), retry: false });
  const match = run.data?.task_id === task.id;
  const tree = useQuery({ queryKey: keys.tree(task.id), queryFn: () => api.tree(task.id), enabled: match });
  const log = useQuery({ queryKey: keys.log(runId), queryFn: () => api.runLog(runId), enabled: match, staleTime: 0, retry: false });
  const current = <Button asChild variant="outline"><Link to={`/tasks/${task.id}`}>Open current task</Link></Button>;
  if (run.isLoading) return <Skeleton className="m-4 h-12" />;
  if (!match || !run.data) return <EmptyState icon={FileQuestion} title="Run not found for this task" action={current} />;
  // Unbound external nodes belong only to the latest attempt, never to historical snapshots.
  const nodes = tree.data?.nodes.filter((n) => n.meta?.run_id === runId) ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskHeader task={task} run={run.data} people={people} historical>{current}</TaskHeader>
      <ExecutionView task={task} run={run.data} nodes={nodes} log={log.data ?? []} people={people} readOnly
        loading={tree.isLoading} treeError={tree.isError} logLoading={log.isLoading} logError={log.isError} />
    </div>
  );
}

function TaskExecution({ task }: { task: Task }) {
  const me = useMe();
  const people = useUserMap();
  const inbox = useInbox(me.id); // kept live by the shell
  const { run, tree, log, delegation } = useTaskLive(task.id);
  const r = run.data ?? null;
  const nodes = currentRunNodes(tree.data?.nodes ?? [], r);
  const labels = new Set(nodes.filter((n) => nodeStatus(n) === "waiting").map((n) => waitingLabel(n, inbox.data ?? [], people, me.id)));
  const waiting = labels.has("Needs you") ? "Needs you" : labels.size === 1 ? [...labels][0] : "Needs input";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskHeader task={task} run={r} people={people} waiting={r?.status === "waiting" ? waiting : undefined} settling={finishingStep(r, nodes)}>
        <EditTaskButton task={task} />
        {!run.isLoading && !run.isError && <RunControls task={task} run={r} />}
      </TaskHeader>
      <ExecutionView
        key={r?.id ?? task.id}
        task={task}
        run={r}
        delegation={delegation}
        treeError={run.isError || tree.isError}
        logLoading={log.isLoading}
        logError={log.isError}
        nodes={tree.data?.nodes ?? []}
        log={log.data ?? []}
        people={people}
        decisions={inbox.data ?? []}
        viewerId={me.id}
        loading={tree.isLoading || run.isLoading}
      />
    </div>
  );
}

interface ExecutionViewProps {
  task: Task;
  run: Run | null;
  nodes: AgentNode[];
  log: RunLogEntry[];
  people: Map<ID, { id: ID; name: string }>;
  /** The viewer's pending decisions. Empty on a share link. */
  decisions?: Decision[];
  loading?: boolean;
  treeError?: boolean;
  logLoading?: boolean;
  logError?: boolean;
  delegation?: ID | null;
  /** A share link: watch only. */
  readOnly?: boolean;
  /** The signed-in user, to tell "needs you" from "needs Mara". */
  viewerId?: ID;
}

const NO_DECISIONS: Decision[] = [];

/** The split: the tree canvas on the left, the inspector on the right. The share link shows the same thing, read-only. */
export function ExecutionView({ task, run, nodes: allNodes, log, people, decisions = NO_DECISIONS, loading, treeError, logLoading, logError, delegation, readOnly, viewerId }: ExecutionViewProps) {
  const nodes = useMemo(() => currentRunNodes(allNodes, run), [allNodes, run]);
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const [pane, setPane] = useState<"tree" | "inspector">(!loading && !nodes.length ? "inspector" : "tree");
  const [highlight, setHighlight] = useState<ID | null>(null);
  const [selectedId, setSelectedId] = useState<ID | null>(null);
  const selected = selectedId ? (tree.byId.get(selectedId) ?? null) : null;
  const canvas = useRef<AgentTreeHandle>(null);

  // From the inspector: select and bring the agent into view. From the canvas: the click already is on it.
  const selectAndShow = (id: ID | null) => {
    setSelectedId(id);
    if (id) canvas.current?.focus(id);
  };

  const select = (id: ID | null) => {
    setSelectedId(id);
    setHighlight(null);
    if (id) setPane("inspector");
  };
  const needsLabel = (agent: AgentNode) => waitingLabel(agent, decisions, people, readOnly ? undefined : viewerId);

  return (
    <div className="@container/execution flex min-h-0 flex-1 flex-col">
      <div className="flex justify-center border-b py-1 @min-[48rem]/execution:hidden">
        <SegmentedControl aria-label="Task view" value={pane} onChange={setPane} options={[
          { value: "tree", label: "Agent tree" }, { value: "inspector", label: "Inspector" },
        ]} />
      </div>
      <ResizablePanelGroup orientation="horizontal" data-pane={pane} className="execution-split min-h-0 flex-1">
        <ResizablePanel defaultSize="66%" minSize="36%">
          <section aria-label="Agent tree" className="h-full bg-subtle">
            {loading ? (
              <div className="flex h-full items-center gap-8 p-12" aria-busy>
                <Skeleton className="h-18 w-55" />
                <div className="grid gap-4">
                  <Skeleton className="h-18 w-55" />
                  <Skeleton className="h-18 w-55" />
                </div>
              </div>
            ) : treeError ? (
              <EmptyState icon={FileQuestion} title="Could not load the agent tree" description="Check your connection and refresh the task." />
            ) : nodes.length > 0 ? (
              <AgentTree
                ref={canvas} tree={tree} nodes={nodes} selectedId={selected?.id ?? null} onSelect={select}
                needsLabel={needsLabel} highlight={highlight} onHighlight={setHighlight} delegation={delegation}
              />
            ) : (
              <EmptyState
                icon={Bot}
                title={readOnly && run && !isActiveRun(run) ? "No agents recorded for this run" : "No agents yet"}
                description={
                  readOnly && run && !isActiveRun(run) ? "See Activity for the run log." : readOnly
                    ? "They appear here as soon as the team deploys them."
                    : "Deploy and a lead agent picks up this task, starting sub-agents as it needs them."
                }
                action={!readOnly && !isActiveRun(run) ? <DeployButton task={task} /> : undefined}
              />
            )}
          </section>
        </ResizablePanel>
        <ResizableHandle className="focus-visible:ring-0 hover:bg-border-strong data-[separator=active]:bg-brand" />
        <ResizablePanel defaultSize="34%" minSize={380} maxSize="60%">
          <Inspector
            task={task} run={run} tree={tree} log={log} people={people} selected={selected}
            onSelect={selectAndShow} highlight={highlight} onHighlight={setHighlight}
            logLoading={logLoading} logError={logError} decisions={decisions} readOnly={readOnly} viewerId={viewerId}
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
