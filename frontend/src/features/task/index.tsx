import { Bot, FileQuestion } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "@/api/client";
import { firstName, useInbox, useTask, useUserMap } from "@/api/hooks";
import type { AgentNode, Decision, ID, Run, RunLogEntry, Task } from "@/api/types";
import { EmptyState, useBreadcrumb } from "@/components/app";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Skeleton } from "@/components/ui/skeleton";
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
  const { taskId = "" } = useParams();
  const task = useTask(taskId);
  useBreadcrumb([{ label: "Board", to: "/board" }, { label: task.data?.title ?? "Task" }]);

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

function TaskExecution({ task }: { task: Task }) {
  const me = useMe();
  const people = useUserMap();
  const inbox = useInbox(me.id); // kept live by the shell
  const { run, tree, log } = useTaskLive(task.id);
  const r = run.data ?? null;
  // When the run waits on somebody else's answer, say whose.
  const asked = r && r.status === "waiting" && r.user_id !== me.id ? firstName(people.get(r.user_id)) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskHeader task={task} run={r} people={people} askedName={asked}>
        <RunControls task={task} run={r} />
      </TaskHeader>
      <ExecutionView
        task={task}
        run={r}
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
  /** A share link: watch only. */
  readOnly?: boolean;
  /** The signed-in user, to tell "needs you" from "needs Mara". */
  viewerId?: ID;
}

const NO_DECISIONS: Decision[] = [];

/** The split: the tree canvas on the left, the inspector on the right. The share link shows the same thing, read-only. */
export function ExecutionView({ task, run, nodes: allNodes, log, people, decisions = NO_DECISIONS, loading, readOnly, viewerId }: ExecutionViewProps) {
  const nodes = useMemo(() => currentRunNodes(allNodes, run), [allNodes, run]);
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const [selectedId, setSelectedId] = useState<ID | null>(null);
  const selected = selectedId ? (tree.byId.get(selectedId) ?? null) : null;
  const canvas = useRef<AgentTreeHandle>(null);

  // From the inspector: select and bring the agent into view. From the canvas: the click already is on it.
  const selectAndShow = (id: ID | null) => {
    setSelectedId(id);
    if (id) canvas.current?.focus(id);
  };

  // Amber always means "waiting on a person"; say which person when it is not the viewer.
  const needsLabel = (agent: AgentNode) => {
    if (readOnly) return "Needs input";
    const askedId = typeof agent.meta?.asked_user_id === "string" ? agent.meta.asked_user_id : agent.owner_user_id;
    const owner = askedId ? people.get(askedId) : undefined;
    return !owner || owner.id === viewerId ? "Needs you" : `Needs ${owner.name.split(" ")[0]}`;
  };

  return (
    <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
      <ResizablePanel defaultSize="65%" minSize="30%">
        <section aria-label="Agent tree" className="h-full bg-subtle">
          {loading ? (
            <div className="flex h-full items-center gap-12 p-12" aria-busy>
              <Skeleton className="h-18 w-55" />
              <div className="grid gap-4">
                <Skeleton className="h-18 w-55" />
                <Skeleton className="h-18 w-55" />
              </div>
            </div>
          ) : nodes.length > 0 ? (
            <AgentTree ref={canvas} nodes={nodes} selectedId={selected?.id ?? null} onSelect={setSelectedId} needsLabel={needsLabel} />
          ) : (
            <EmptyState
              icon={Bot}
              title="No agents yet"
              description={
                readOnly
                  ? "They appear here as soon as the team deploys them."
                  : "Deploy and a lead agent picks up this task, starting sub-agents as it needs them."
              }
              action={!readOnly && (!run || !["starting", "running", "waiting", "paused"].includes(run.status)) ? <DeployButton task={task} /> : undefined}
            />
          )}
        </section>
      </ResizablePanel>
      <ResizableHandle className="focus-visible:ring-0 hover:bg-border-strong data-[separator=active]:bg-brand" />
      <ResizablePanel defaultSize="35%" minSize={380} maxSize="60%">
        <Inspector task={task} run={run} tree={tree} log={log} people={people} selected={selected} onSelect={selectAndShow} decisions={decisions} readOnly={readOnly} viewerId={viewerId} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
