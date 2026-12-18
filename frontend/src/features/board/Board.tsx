import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Sparkles, SquareKanban } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { firstName, keys, sortByPosition, useActiveRuns, useApplyTask, useUserMap } from "@/api/hooks";
import { TASK_STATUSES, type ID, type Run, type Task, type TaskStatus, type User } from "@/api/types";
import { EmptyState, PageActions, PageHeader } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { NewTask } from "./NewTask";
import { PlanDialog } from "./PlanDialog";
import { TaskCard, TaskCardBody, type TaskAgents } from "./TaskCard";

const COLUMN_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  review: "Review",
  done: "Done",
};

interface DropTarget {
  status: TaskStatus;
  beforeId: ID | null; // insert before this card; null = end of column
}

export function Board({ projectId }: { projectId: ID }) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  const users = useUserMap();
  const tasks = useQuery({ queryKey: keys.tasks(projectId), queryFn: () => api.tasks(projectId) });
  const pending = useRef(new Set<ID>()); // tasks with a PATCH in flight: their echoes must not undo the optimistic move
  const [activeId, setActiveId] = useState<ID | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [startAdding, setStartAdding] = useState(false); // "Add a task" on the empty board opens the Backlog composer

  // The shell subscribes to `global`, so every event arrives here: filter on the data, not the topic.
  useLive([`project:${projectId}`], (e) => {
    if (e.type === "task.created" || e.type === "task.updated") {
      if (e.data.project_id !== projectId || pending.current.has(e.data.id)) return;
      const cur = qc.getQueryData<Task[]>(keys.tasks(projectId))?.find((t) => t.id === e.data.id);
      if (cur && cur.updated_at > e.data.updated_at) return; // stale echo
      applyTask(e.data);
    }
    if (e.type === "task.deleted" && e.data.project_id === projectId) applyTask(e.data, true);
    if (e.type === "agent_node.upserted") applyNode(qc, e.data);
  });

  const list = tasks.data ?? [];
  const agents = useTaskAgents(list, users);

  const move = useMutation({
    mutationFn: ({ id, status, position }: { id: ID; status: TaskStatus; position: number }) =>
      api.patchTask(id, { status, position }),
    onMutate: ({ id, status, position }) => {
      pending.current.add(id);
      const prev = qc.getQueryData<Task[]>(keys.tasks(projectId));
      qc.setQueryData<Task[]>(keys.tasks(projectId), (l = []) =>
        l.map((t) => (t.id === id ? { ...t, status, position } : t)),
      );
      return prev;
    },
    onSuccess: (task) => applyTask(task),
    onError: (_e, _v, prev) => {
      qc.setQueryData(keys.tasks(projectId), prev);
      toast.error("Could not move the task. It is back where it was.");
    },
    onSettled: (_d, _e, v) => pending.current.delete(v.id),
  });

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  const columns = new Map<TaskStatus, Task[]>(TASK_STATUSES.map((s) => [s, []]));
  for (const t of list) columns.get(t.status)?.push(t);
  for (const col of columns.values()) col.sort(sortByPosition);

  const computeTarget = (e: DragMoveEvent | DragEndEvent): DropTarget | null => {
    const over = e.over;
    if (!over) return null;
    const id = String(over.id);
    if (id.startsWith("col:")) return { status: id.slice(4) as TaskStatus, beforeId: null };
    const overTask = list.find((t) => `card:${t.id}` === id);
    if (!overTask) return null;
    if (overTask.id === e.active.id) {
      const full = columns.get(overTask.status) ?? [];
      return { status: overTask.status, beforeId: full[full.findIndex((t) => t.id === overTask.id) + 1]?.id ?? null };
    }
    const col = (columns.get(overTask.status) ?? []).filter((t) => t.id !== e.active.id);
    const r = e.active.rect.current.translated;
    const below = r ? r.top + r.height / 2 > over.rect.top + over.rect.height / 2 : false;
    const idx = col.findIndex((t) => t.id === overTask.id);
    const beforeId = below ? (col[idx + 1]?.id ?? null) : overTask.id;
    return { status: overTask.status, beforeId };
  };

  const onDragEnd = (e: DragEndEvent) => {
    const t = computeTarget(e);
    setActiveId(null);
    setTarget(null);
    const task = list.find((x) => x.id === e.active.id);
    if (!t || !task) return;
    const col = (columns.get(t.status) ?? []).filter((x) => x.id !== task.id);
    const idx = t.beforeId ? col.findIndex((x) => x.id === t.beforeId) : col.length;
    const prev = col[idx - 1];
    const next = col[idx];
    if (task.status === t.status && (prev?.id ?? null) === findPrevId(columns.get(t.status)!, task.id)) return; // no-op
    const position =
      prev && next ? (prev.position + next.position) / 2 : prev ? prev.position + 1 : next ? next.position - 1 : 1;
    move.mutate({ id: task.id, status: t.status, position });
  };

  // If the dragged card is deleted by someone else mid-drag, drop the drag.
  useEffect(() => {
    if (activeId && !list.some((t) => t.id === activeId)) {
      setActiveId(null);
      setTarget(null);
    }
  }, [activeId, list]);

  if (tasks.isLoading) return <BoardSkeleton />;
  if (tasks.isError)
    return (
      <EmptyState
        icon={SquareKanban}
        title="Could not load the board"
        description="Check your connection and try again."
        action={
          <Button variant="outline" onClick={() => tasks.refetch()}>
            Try again
          </Button>
        }
      />
    );

  const active = list.find((t) => t.id === activeId);
  const offers = list.filter((t) => t.offered_to_id).length;
  const running = [...agents.values()].reduce((sum, a) => sum + a.agents, 0);
  const summary = [
    `${list.length} ${list.length === 1 ? "task" : "tasks"}`,
    offers > 0 ? `${offers} offered` : null,
    running > 0 ? `${running} ${running === 1 ? "agent" : "agents"} at work` : null,
  ].filter(Boolean);

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PageActions>
        <Button onClick={() => setPlanOpen(true)}>
          <Sparkles strokeWidth={1.5} />
          Plan from brief
        </Button>
      </PageActions>
      <PageHeader title="Board" description={<span className="tabular-nums">{summary.join(" · ")}</span>} className="shrink-0 px-6 pt-6 pb-4" />
      {list.length === 0 && !startAdding ? (
        <EmptyState
          icon={SquareKanban}
          title="No tasks yet"
          description="Paste the client's brief and the project manager drafts the backlog."
          className="h-auto flex-1"
          action={
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setStartAdding(true)}>
                Add a task
              </Button>
              <Button onClick={() => setPlanOpen(true)}>Plan from brief</Button>
            </div>
          }
        />
      ) : (
        <DndContext
          sensors={sensors}
          onDragStart={(e: DragStartEvent) => setActiveId(String(e.active.id))}
          onDragMove={(e) => setTarget(computeTarget(e))}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            setActiveId(null);
            setTarget(null);
          }}
        >
          <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto px-6">
            {TASK_STATUSES.map((s) => (
              <Column
                key={s}
                status={s}
                tasks={columns.get(s)!}
                target={target?.status === s ? target : null}
                activeId={activeId}
                users={users}
                agents={agents}
                projectId={projectId}
              startAdding={startAdding && s === "backlog"}
              />
            ))}
            {/* A flex scroller drops its end padding; this keeps the 24px gutter after the last column. */}
            <div className="w-2 shrink-0" aria-hidden />
          </div>
          <DragOverlay dropAnimation={{ duration: 150, easing: "ease-out" }}>
            {active ? (
              <div className="rotate-1 cursor-grabbing rounded-lg border border-border-strong bg-card shadow-lift">
                <TaskCardBody task={active} users={users} agents={agents.get(active.id)} />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}
      <PlanDialog projectId={projectId} open={planOpen} onOpenChange={setPlanOpen} />
    </div>
  );
}

function findPrevId(col: Task[], id: ID): ID | null {
  const i = col.findIndex((t) => t.id === id);
  return i > 0 ? col[i - 1].id : null;
}

/**
 * What the agents are doing per task, for the card's metadata row: one entry per task with a live run.
 * The trees stay current through `agent_node.upserted` (applyNode), the runs through the shell.
 */
function useTaskAgents(tasks: Task[], users: Map<ID, User>): Map<ID, TaskAgents> {
  const me = useMe();
  const runs = useActiveRuns();
  const ids = new Set(tasks.map((t) => t.id));
  const live = (runs.data ?? []).filter((r) => ids.has(r.task_id));
  const byTask = new Map<ID, Run>(live.map((r) => [r.task_id, r]));
  const taskIds = [...byTask.keys()];
  const trees = useQueries({
    queries: taskIds.map((id) => ({ queryKey: keys.tree(id), queryFn: () => api.tree(id), retry: false })),
  });
  const out = new Map<ID, TaskAgents>();
  taskIds.forEach((id, i) => {
    const run = byTask.get(id)!;
    const nodes = trees[i]?.data?.nodes ?? [];
    const working = nodes.filter((n) => n.status === "running" || n.status === "waiting").length;
    const asking = run.status === "waiting" || nodes.some((n) => n.status === "waiting" && n.meta?.activity !== "Paused" && run.status !== "paused");
    // The question goes to whoever started the run.
    out.set(id, { status: run.status, agents: working, asking, askingUser: run.user_id === me.id ? undefined : firstName(users.get(run.user_id)) });
  });
  return out;
}

function Column(props: {
  status: TaskStatus;
  tasks: Task[];
  target: DropTarget | null;
  activeId: ID | null;
  users: Map<ID, User>;
  agents: Map<ID, TaskAgents>;
  projectId: ID;
  startAdding: boolean;
}) {
  const { status, tasks, target, activeId, users, agents, projectId } = props;
  const { setNodeRef } = useDroppable({ id: `col:${status}` });
  const [adding, setAdding] = useState(props.startAdding);
  const showEndLine = !!target && target.beforeId === null;
  const label = COLUMN_LABEL[status];
  return (
    <section className="group/column flex min-w-60 flex-[0_1_17.5rem] flex-col" aria-label={label}>
      <header className="flex h-8 shrink-0 items-center gap-2 pr-0.5 pl-1">
        <h2 className="text-13 font-medium">{label}</h2>
        <span className="text-13 text-muted-foreground tabular-nums">{tasks.length}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Add a task to ${label}`}
              onClick={() => setAdding(true)}
              className={cn(
                "ml-auto text-muted-foreground opacity-0 transition-opacity group-hover/column:opacity-100 focus-visible:opacity-100 [&_svg]:size-4!",
                adding && "opacity-100",
              )}
            >
              <Plus strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Add a task</TooltipContent>
        </Tooltip>
      </header>
      {/* The whole column below the header is the drop zone, so a card can be dropped into empty space. */}
      <div ref={setNodeRef} className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pt-1 pb-6">
        {tasks.map((t) => (
          <div key={t.id} className="relative">
            {target?.beforeId === t.id && <DropLine className="-top-[5px]" />}
            <TaskCard task={t} users={users} agents={agents.get(t.id)} ghost={t.id === activeId} />
          </div>
        ))}
        {showEndLine && (
          <div className="relative h-0">
            <DropLine className={tasks.length ? "-top-[5px]" : "top-0"} />
          </div>
        )}
        {/* New tasks land at the end of the column, so the composer sits there too. */}
        {adding && <NewTask projectId={projectId} status={status} onDone={() => setAdding(false)} />}
        {tasks.length === 0 && !adding && !showEndLine && <p className="px-1 py-1 text-13 text-placeholder">No tasks</p>}
      </div>
    </section>
  );
}

/** Where the dragged card will land: a 2px accent line in the gap between cards. */
function DropLine({ className }: { className?: string }) {
  return <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-brand", className)} />;
}

const SKELETON_ROWS = [3, 2, 3, 1, 2];

export function BoardSkeleton() {
  return (
    <div className="flex h-full flex-col" aria-busy aria-label="Loading the board">
      <div className="px-6 pt-6 pb-4">
        <Skeleton className="h-7 w-24" />
        <Skeleton className="mt-1.5 h-4 w-40" />
      </div>
      <div className="flex min-h-0 flex-1 gap-4 overflow-hidden px-6">
        {SKELETON_ROWS.map((rows, i) => (
          <div key={i} className="flex min-w-60 flex-[0_1_17.5rem] flex-col gap-2">
            <div className="flex h-8 items-center pl-1">
              <Skeleton className="h-4 w-20" />
            </div>
            {Array.from({ length: rows }, (_, j) => (
              <Skeleton key={j} className="h-[76px] w-full rounded-lg" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
