import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Over,
} from "@dnd-kit/core";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { Circle, CircleCheck, CircleDashed, CircleDot, CircleEllipsis, Plus, Sparkles, SquareKanban } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { activeAgents, agentsInRuns, keys, sortByPosition, useActiveRuns, useApplyTask, useInbox, useUserMap } from "@/api/hooks";
import { TASK_STATUSES, type ID, type Task, type TaskStatus, type User } from "@/api/types";
import { Digits, EmptyState, PageActions, PageHeader } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { hasQuestion, needsViewer } from "@/lib/run-status";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { NewTask } from "./NewTask";
import { PlanDialog } from "./PlanDialog";
import { cardSurface, TaskCard, TaskCardBody, type TaskAgents } from "./TaskCard";
import { insertionSlots, keyboardSlot, targetFor, type DropTarget } from "./drag";

const COLUMN_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  review: "Review",
  done: "Done",
};

const COLUMN_ICON = { backlog: CircleDashed, todo: Circle, in_progress: CircleDot, review: CircleEllipsis, done: CircleCheck };

const TRACK = "flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-4 sm:px-6 sm:pb-6";
// Fit all five as soon as the board itself is wide enough, including 1280px with the sidebar open.
const LANE = "flex min-w-[min(76vw,18rem)] flex-1 flex-col rounded-xl @min-[30rem]/board:min-w-[min(42cqw,16rem)] @min-[48rem]/board:min-w-[max(13rem,22cqw)] @min-[64rem]/board:min-w-0";

export function Board({ projectId }: { projectId: ID }) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  const users = useUserMap();
  const tasks = useQuery({ queryKey: keys.tasks(projectId), queryFn: () => api.tasks(projectId) });
  const mutationKey = keys.moveTask(projectId);
  const pending = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => (mutation.state.variables as { id: ID }).id,
  });
  const [activeId, setActiveId] = useState<ID | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [startAdding, setStartAdding] = useState(false); // "Add a task" on the empty board opens the Backlog composer

  // useShellLive guards the optimistic move with this same mutation key, even after navigation.
  const list = tasks.data ?? [];
  const { agents, runSummary } = useTaskAgents(list);

  const move = useMutation({
    mutationKey,
    mutationFn: ({ id, status, position }: { id: ID; status: TaskStatus; position: number }) =>
      api.patchTask(id, { status, position }),
    onMutate: ({ id, status, position }) => {
      const prev = qc.getQueryData<Task[]>(keys.tasks(projectId))?.find((t) => t.id === id);
      qc.setQueryData<Task[]>(keys.tasks(projectId), (l = []) =>
        l.map((t) => (t.id === id ? { ...t, status, position } : t)),
      );
      return prev;
    },
    onSuccess: (task) => {
      if (qc.getQueryData<Task[]>(keys.tasks(projectId))?.some((t) => t.id === task.id)) applyTask(task);
    },
    onError: (_e, { id }, prev) => {
      // Do not undo updates to other cards or resurrect a task that was deleted in the meantime.
      if (prev) qc.setQueryData<Task[]>(keys.tasks(projectId), (l) => l?.map((t) => t.id === id ? prev : t));
      toast.error("Could not move the task. It is back where it was.");
    },
  });

  const columns = new Map<TaskStatus, Task[]>(TASK_STATUSES.map((s) => [s, []]));
  for (const t of list) columns.get(t.status)?.push(t);
  for (const col of columns.values()) col.sort(sortByPosition);

  // Preserve native touch scrolling unless a stationary finger deliberately picks up a card.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape", "Tab"], end: ["Space", "Enter"] },
      coordinateGetter: (event, { active }) => {
        if (!event.code.startsWith("Arrow")) return;
        event.preventDefault();
        setTarget((t) => t && keyboardSlot(columns, String(active), t, event.code));
      },
    }),
  );
  const describe = (over: Over | null) => {
    const t = targetFor(over, list);
    if (!t) return "Outside the board";
    const before = list.find((task) => task.id === t.beforeId);
    return `${COLUMN_LABEL[t.status]}, ${before ? `before ${before.title}` : "at the end"}`;
  };

  const onDragEnd = (e: DragEndEvent) => {
    // Keyboard users can confirm the visible slot before dnd-kit measures the next collision.
    const t = e.activatorEvent instanceof KeyboardEvent ? target : targetFor(e.over, list);
    setActiveId(null);
    setTarget(null);
    const task = list.find((x) => x.id === e.active.id);
    if (!t || !task || pending.includes(task.id)) return;
    const col = (columns.get(t.status) ?? []).filter((x) => x.id !== task.id);
    const idx = t.beforeId ? col.findIndex((x) => x.id === t.beforeId) : col.length;
    if (idx < 0) return; // the destination card moved or disappeared during the drag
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
  const summary = [
    `${list.length} ${list.length === 1 ? "task" : "tasks"}`,
    offers > 0 ? `${offers} offered` : null,
    runSummary,
  ].filter(Boolean).join(" · ");
  const destination = target && columns.get(target.status)!.filter((task) => task.id !== activeId);
  const position = destination && (target?.beforeId ? destination.findIndex((t) => t.id === target.beforeId) : destination.length);
  const placement = target && position != null ? `${COLUMN_LABEL[target.status]} · Position ${position + 1}` : "Outside the board";

  return (
    <div className="@container/board flex h-full min-w-0 flex-col">
      <PageActions>
        <Button aria-label="Plan from brief" onClick={() => setPlanOpen(true)}>
          <Sparkles strokeWidth={1.5} />
          <span className="max-[360px]:hidden">Plan from brief</span>
        </Button>
      </PageActions>
      <PageHeader
        title={active ? active.title : "Board"}
        description={
          active ? (
            <span className="text-brand">
              <Digits>{placement}</Digits>
              {keyboard && <span className="text-muted-foreground"> · Enter to drop · Esc to cancel</span>}
            </span>
          ) : <Digits>{summary}</Digits>
        }
        className="shrink-0 px-4 pt-4 pb-4 sm:px-6 sm:pt-6"
      />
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
          collisionDetection={insertionSlots(columns, keyboard ? target : null)}
          accessibility={{
            screenReaderInstructions: { draggable: "Enter opens the task. Space picks it up. Use arrows to move, Space to drop or Escape to cancel." },
            announcements: {
              onDragStart: ({ active }) => `Picked up ${list.find((t) => t.id === active.id)?.title}.`,
              onDragOver: ({ over }) => describe(over),
              onDragEnd: ({ over }) => over ? `Dropped in ${describe(over)}.` : "Move cancelled.",
              onDragCancel: () => "Move cancelled.",
            },
          }}
          onDragStart={(e) => {
            const id = String(e.active.id);
            const byKey = e.activatorEvent instanceof KeyboardEvent;
            setKeyboard(byKey);
            setActiveId(id);
            const task = list.find((t) => t.id === id);
            if (byKey && task) {
              const lane = columns.get(task.status)!;
              setTarget({ status: task.status, beforeId: lane[lane.indexOf(task) + 1]?.id ?? null });
            }
          }}
          onDragOver={(e) => {
            if (!(e.activatorEvent instanceof KeyboardEvent)) setTarget(targetFor(e.over, list));
          }}
          onDragEnd={onDragEnd}
          onDragCancel={({ activatorEvent }) => {
            setActiveId(null);
            setTarget(null);
            if (activatorEvent instanceof KeyboardEvent && activatorEvent.target instanceof HTMLElement) {
              activatorEvent.target.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          }}
        >
          <div className={TRACK}>
            {TASK_STATUSES.map((s) => (
              <Column
                key={s}
                status={s}
                tasks={columns.get(s)!}
                target={target?.status === s ? target : null}
                keyboard={keyboard}
                activeId={activeId}
                users={users}
                agents={agents}
                projectId={projectId}
                pending={pending}
                startAdding={startAdding && s === "backlog"}
              />
            ))}
          </div>
          <DragOverlay dropAnimation={keyboard || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? null : { duration: 150, easing: "ease-out" }}>
            {active ? (
              <div aria-hidden className={cn("pointer-events-none scale-95 cursor-grabbing rounded-lg border shadow-lift motion-safe:rotate-1", cardSurface(agents.get(active.id)), keyboard && "invisible")}>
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

/** Run summaries include waiting children. Only the viewer's pending inbox can say "Needs you". */
function useTaskAgents(tasks: Task[]) {
  const inbox = useInbox(useMe().id);
  const runs = useActiveRuns();
  const ids = new Set(tasks.map((t) => t.id));
  const live = (runs.data ?? []).filter((r) => ids.has(r.task_id));
  const agents = new Map<ID, TaskAgents>();
  for (const run of live) {
    const mine = needsViewer(run, inbox.data ?? []);
    agents.set(run.task_id, {
      status: mine || hasQuestion(run) ? "waiting" : run.status,
      agents: activeAgents(run),
      needsViewer: mine,
    });
  }
  return { agents, runSummary: agentsInRuns(live) };
}

function Column(props: {
  status: TaskStatus;
  tasks: Task[];
  target: DropTarget | null;
  keyboard: boolean;
  activeId: ID | null;
  users: Map<ID, User>;
  agents: Map<ID, TaskAgents>;
  projectId: ID;
  pending: ID[];
  startAdding: boolean;
}) {
  const { status, tasks, target, activeId, users, agents, projectId } = props;
  const { setNodeRef } = useDroppable({ id: `col:${status}` });
  const [adding, setAdding] = useState(props.startAdding);
  const body = useRef<HTMLDivElement>(null);
  const showEndLine = !!target && target.beforeId === null;
  const label = COLUMN_LABEL[status];
  const Icon = COLUMN_ICON[status];
  const add = () => {
    if (adding) body.current?.querySelector("textarea")?.focus();
    else setAdding(true);
  };
  return (
    <section
      ref={setNodeRef}
      className={cn(LANE, "transition-colors", target && "bg-brand-subtle ring-1 ring-brand/50 ring-inset")}
      aria-label={label}
    >
      <header className={cn("flex h-10 shrink-0 items-center gap-2 rounded-t-xl pr-2 pl-3", !target && "bg-muted/70")}>
        <Icon
          strokeWidth={1.75}
          className={cn(
            "size-4 text-muted-foreground",
            status === "in_progress" && "text-brand",
            status === "done" && "text-status-done",
          )}
        />
        <h2 className="type-title">{label}</h2>
        <span className="type-meta min-w-5 rounded-md bg-border/80 px-1 text-center font-mono leading-5 text-foreground-secondary">{tasks.length}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Add a task to ${label}`}
              onClick={add}
              className={cn(
                "ml-auto text-muted-foreground hover:bg-border pointer-coarse:size-8",
                adding && "bg-border text-foreground",
              )}
            >
              <Plus strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Add a task</TooltipContent>
        </Tooltip>
      </header>
      {/* Keep the neutral tray snug around the cards. Empty space below remains a drop target. */}
      <div ref={body} className={cn("flex min-h-0 flex-col gap-2 overflow-y-auto rounded-b-xl p-1.5", !target && "bg-muted/70")}>
        {tasks.map((t) => (
          <div key={t.id} className="relative shrink-0">
            {target?.beforeId === t.id && <DropLine keyboard={props.keyboard} className="-top-[5px]" />}
            <TaskCard task={t} users={users} agents={agents.get(t.id)} ghost={t.id === activeId} moving={props.pending.includes(t.id)} />
          </div>
        ))}
        {showEndLine && (
          <div className="relative h-0">
            <DropLine keyboard={props.keyboard} className={tasks.length ? "-top-[5px]" : "top-0"} />
          </div>
        )}
        {/* New tasks land at the end of the column, so the composer sits there too. */}
        {adding && <NewTask projectId={projectId} status={status} onDone={() => setAdding(false)} />}
        {tasks.length === 0 && !adding && (
          <Button variant="ghost" className="type-small h-16 text-muted-foreground hover:bg-border/60" onClick={add}>
            {activeId ? "Drop a task here" : <><Plus strokeWidth={1.5} />Add a task</>}
          </Button>
        )}
      </div>
    </section>
  );
}

/** Where the dragged card will land: a 2px accent line in the gap between cards. */
function DropLine({ keyboard, className }: { keyboard: boolean; className: string }) {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (keyboard) line.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [keyboard]);
  return (
    <div ref={line} aria-hidden className={cn("pointer-events-none absolute -inset-x-0.5 flex h-0.5 scroll-mx-3 scroll-my-2 items-center justify-between rounded-full bg-brand", className)}>
      <span className="size-1.5 rounded-full bg-brand" />
      <span className="size-1.5 rounded-full bg-brand" />
    </div>
  );
}

const SKELETON_ROWS = [3, 2, 3, 1, 2];

export function BoardSkeleton() {
  return (
    <div className="@container/board flex h-full flex-col" aria-busy aria-label="Loading the board">
      <div className="px-4 pt-4 pb-4 sm:px-6 sm:pt-6">
        <Skeleton className="h-7 w-24" />
        <Skeleton className="mt-1.5 h-4 w-40" />
      </div>
      <div className={TRACK}>
        {SKELETON_ROWS.map((rows, i) => (
          <div key={i} className={cn(LANE, "h-fit max-h-full gap-2 overflow-hidden bg-muted/70 px-1.5 pb-1.5")}>
            <div className="flex h-9 shrink-0 items-center pl-1">
              <Skeleton className="h-4 w-20" />
            </div>
            {Array.from({ length: rows }, (_, j) => (
              <Skeleton key={j} className="h-24 w-full shrink-0 rounded-lg bg-card" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
