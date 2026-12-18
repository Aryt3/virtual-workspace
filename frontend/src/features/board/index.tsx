import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { keys, sortByPosition, useApplyTask, useUserMap } from "@/api/hooks";
import { TASK_STATUSES, type ID, type Task, type TaskStatus, type User } from "@/api/types";
import { Avatar, Empty, firstName, QueryState } from "@/legacy/ui";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";
import { PageActions } from "@/components/app";
import { Button } from "@/components/ui/button";
import { LegacyPage } from "@/legacy/LegacyPage";
import { useCurrentProject, useMe } from "@/session";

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

export function BoardPage() {
  const { project, missing, loading } = useCurrentProject();
  const projects = useQuery({ queryKey: keys.projects, queryFn: api.projects });
  // Ported from the old UI as is; phase two rebuilds this screen on the design system.
  return (
    <LegacyPage>
      {loading ? (
        <QueryState error={null} loading what="projects" />
      ) : missing ? (
        <QueryState error={projects.error} what="projects" />
      ) : !project ? (
        <NoProject />
      ) : (
        <Board projectId={project.id} />
      )}
    </LegacyPage>
  );
}

function NoProject() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const create = useMutation({
    mutationFn: () => api.createProject({ name, client }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
  return (
    <Empty title="Start your first client project">
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <input placeholder="Project name" value={name} onChange={(e) => setName(e.target.value)} required />
        <input placeholder="Client" value={client} onChange={(e) => setClient(e.target.value)} />
        <button className="btn btn-primary">Create project</button>
      </form>
    </Empty>
  );
}

function Board({ projectId }: { projectId: ID }) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  const users = useUserMap();
  const tasks = useQuery({ queryKey: keys.tasks(projectId), queryFn: () => api.tasks(projectId) });
  const pending = useRef(new Set<ID>()); // tasks with a PATCH in flight: their echoes must not undo the optimistic move
  const [activeId, setActiveId] = useState<ID | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [planOpen, setPlanOpen] = useState(false);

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

  // Load trees of tasks that may have agents, so cards can show the running indicator.
  const list = tasks.data ?? [];
  const busy = list.filter((t) => t.status === "in_progress" || t.status === "review");
  const trees = useQueries({
    queries: busy.map((t) => ({ queryKey: keys.tree(t.id), queryFn: () => api.tree(t.id), retry: false })),
  });
  const agentsByTask = new Map<ID, { running: number; waiting: number }>();
  trees.forEach((q, i) => {
    const nodes = q.data?.nodes ?? [];
    agentsByTask.set(busy[i].id, {
      running: nodes.filter((n) => n.status === "running").length,
      waiting: nodes.filter((n) => n.status === "waiting" && n.meta?.activity !== "Paused").length,
    });
  });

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
    onError: (_e, _v, prev) => qc.setQueryData(keys.tasks(projectId), prev),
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
    if (activeId && !list.some((t) => t.id === activeId)) setActiveId(null);
  }, [activeId, list]);

  if (tasks.isLoading || tasks.isError) return <QueryState error={tasks.error} loading={tasks.isLoading} what="tasks" />;
  const active = list.find((t) => t.id === activeId);

  return (
    <div className="board-page">
      <PageActions>
        <Button onClick={() => setPlanOpen(true)}>Plan from brief</Button>
      </PageActions>
      <div className="mb-4 flex items-center gap-5">
        <h1 className="type-page">Board</h1>
        <dl className="stats">
          <div>
            <dt>Tasks</dt>
            <dd>{list.length}</dd>
          </div>
          <div className={list.some((t) => t.offered_to_id) ? "stat-human" : ""}>
            <dt>Open offers</dt>
            <dd>{list.filter((t) => t.offered_to_id).length}</dd>
          </div>
          <div>
            <dt>Agents running</dt>
            <dd>{[...agentsByTask.values()].reduce((a, b) => a + b.running, 0)}</dd>
          </div>
        </dl>
      </div>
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
        <div className="board">
          {TASK_STATUSES.map((s) => (
            <Column
              key={s}
              status={s}
              tasks={columns.get(s)!}
              target={target?.status === s ? target : null}
              activeId={activeId}
              users={users}
              agents={agentsByTask}
              projectId={projectId}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={{ duration: 160, easing: "ease-out" }}>
          {active ? <CardBody task={active} users={users} agents={agentsByTask.get(active.id)} overlay /> : null}
        </DragOverlay>
      </DndContext>
      {planOpen && <PlanDialog projectId={projectId} onClose={() => setPlanOpen(false)} />}
    </div>
  );
}

function findPrevId(col: Task[], id: ID): ID | null {
  const i = col.findIndex((t) => t.id === id);
  return i > 0 ? col[i - 1].id : null;
}

function Column(props: {
  status: TaskStatus;
  tasks: Task[];
  target: DropTarget | null;
  activeId: ID | null;
  users: Map<ID, User>;
  agents: Map<ID, { running: number; waiting: number }>;
  projectId: ID;
}) {
  const { status, tasks, target, activeId, users, agents, projectId } = props;
  const { setNodeRef, isOver } = useDroppable({ id: `col:${status}` });
  const [adding, setAdding] = useState(false);
  const showEndLine = target && target.beforeId === null;
  return (
    <section className={`column col-${status}${target ? " column-target" : ""}`} aria-label={COLUMN_LABEL[status]}>
      <header className="column-head">
        <h2>{COLUMN_LABEL[status]}</h2>
        <span className="column-count">{tasks.length}</span>
        {status === "backlog" && (
          <button className="icon-btn" onClick={() => setAdding(true)} aria-label="Add task" title="Add task">
            +
          </button>
        )}
      </header>
      <div ref={setNodeRef} className={`column-body${isOver ? " over" : ""}`}>
        {adding && <NewTask projectId={projectId} onDone={() => setAdding(false)} />}
        {tasks.map((t) => (
          <div key={t.id} className="card-slot">
            {target?.beforeId === t.id && <div className="drop-line" />}
            <Card task={t} users={users} agents={agents.get(t.id)} dimmed={t.id === activeId} />
          </div>
        ))}
        {showEndLine && <div className="drop-line" />}
        {tasks.length === 0 && !showEndLine && <p className="column-empty">Drop a card here</p>}
      </div>
    </section>
  );
}

function NewTask({ projectId, onDone }: { projectId: ID; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const applyTask = useApplyTask();
  const create = useMutation({
    mutationFn: () => api.createTask(projectId, { title: title.trim(), status: "backlog" }),
    onSuccess: (t) => {
      applyTask(t);
      onDone();
    },
  });
  return (
    <form
      className="new-task"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) create.mutate();
      }}
    >
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title" onKeyDown={(e) => e.key === "Escape" && onDone()} aria-label="New task title" />
      <div className="option-row">
        <button className="btn btn-sm btn-primary" disabled={!title.trim() || create.isPending}>
          Add
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Card({ task, users, agents, dimmed }: { task: Task; users: Map<ID, User>; agents?: { running: number; waiting: number }; dimmed: boolean }) {
  const drag = useDraggable({ id: task.id });
  const drop = useDroppable({ id: `card:${task.id}` });
  const nav = useNavigate();
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      {...drag.listeners}
      {...drag.attributes}
      className={`card${dimmed ? " card-ghost" : ""}`}
      onClick={() => nav(`/tasks/${task.id}`)}
      onKeyDown={(e) => {
        if (e.key === "Enter") nav(`/tasks/${task.id}`);
        else drag.listeners?.onKeyDown?.(e);
      }}
    >
      <CardBody task={task} users={users} agents={agents} />
    </div>
  );
}

function CardBody({ task, users, agents, overlay }: { task: Task; users: Map<ID, User>; agents?: { running: number; waiting: number }; overlay?: boolean }) {
  const assignee = task.assignee_id ? users.get(task.assignee_id) : null;
  const offered = task.offered_to_id ? users.get(task.offered_to_id) : null;
  return (
    <div className={`card-body${overlay ? " card-overlay" : ""}`}>
      <div className="card-top">
        <p className="card-title">{task.title}</p>
        {!overlay && <CardMenu task={task} users={users} />}
      </div>
      {task.required_expertise.length > 0 && (
        <ul className="tags" aria-label="Required expertise">
          {task.required_expertise.map((x) => (
            <li key={x} className="tag">
              {x}
            </li>
          ))}
        </ul>
      )}
      {task.offered_to_id && (
        <p className="offer-flag">
          <span className="offer-glyph" aria-hidden>
            ?
          </span>
          Offered to {offered ? firstName(offered) : "a teammate"}, waiting for an answer
        </p>
      )}
      <div className="card-foot">
        {agents && (agents.running > 0 || agents.waiting > 0) ? (
          <span className="agents-flag" title={`${agents.running} running, ${agents.waiting} waiting for input`}>
            <span className="agents-pulse" aria-hidden />
            {agents.running} agent{agents.running === 1 ? "" : "s"}
            {agents.waiting > 0 && <span className="agents-wait">{agents.waiting} asking</span>}
          </span>
        ) : (
          <span />
        )}
        {assignee ? (
          <span className="assignee">
            <Avatar user={assignee} size={20} />
            {firstName(assignee)}
          </span>
        ) : (
          <span className="assignee muted">Unassigned</span>
        )}
      </div>
    </div>
  );
}

function CardMenu({ task, users }: { task: Task; users: Map<ID, User> }) {
  const [open, setOpen] = useState(false);
  // The column scrolls, so it would clip an absolutely placed menu; place it against the viewport instead.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const applyTask = useApplyTask();
  const me = useMe();
  const ref = useRef<HTMLDivElement>(null);
  const offer = useMutation({
    // In-app only: never pass sms/call channels from here.
    mutationFn: (user_id?: ID) => api.offer(task.id, user_id ? { user_id } : {}),
    onSuccess: (r) => {
      applyTask(r.task);
      setOpen(false);
    },
  });
  // The backend's ranking (skills, then current load) and who already passed this task on.
  const candidates = useQuery({
    queryKey: ["candidates", task.id],
    queryFn: () => api.candidates(task.id),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const shut = (e: Event) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("scroll", shut, true); // a fixed menu would float away from its card
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("scroll", shut, true);
    };
  }, [open]);
  const ranked = candidates.data
    ? candidates.data.map((c) => ({ u: c.user, score: c.overlap, load: c.open_tasks, delegated: c.delegated }))
    : [...users.values()]
        .map((u) => ({ u, score: u.expertise.filter((x) => task.required_expertise.includes(x)).length, load: null as number | null, delegated: false }))
        .sort((a, b) => b.score - a.score);
  return (
    <div className="card-menu" ref={ref} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        className="icon-btn"
        aria-label="Offer this task"
        aria-expanded={open}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ top: Math.min(r.bottom + 4, window.innerHeight - 340), left: Math.max(8, Math.min(r.right - 250, window.innerWidth - 258)) });
          setOpen((o) => !o);
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
          <circle cx="3" cy="8" r="1.5" fill="currentColor" />
          <circle cx="8" cy="8" r="1.5" fill="currentColor" />
          <circle cx="13" cy="8" r="1.5" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div className="menu" role="menu" style={at ? { position: "fixed", top: at.top, left: at.left, right: "auto" } : undefined}>
          <button role="menuitem" onClick={() => offer.mutate(undefined)} disabled={offer.isPending}>
            <b>Auto-match</b>
            <span>Offer to the best expertise match</span>
          </button>
          <div className="menu-sep">Offer to</div>
          {ranked.map(({ u, score, load, delegated }) => (
            <button
              role="menuitem"
              key={u.id}
              onClick={() => offer.mutate(u.id)}
              disabled={offer.isPending || delegated}
              title={delegated ? `${u.name} already passed this task on` : undefined}
            >
              <span className="menu-user">
                <Avatar user={u} size={18} />
                {u.id === me.id ? `${u.name} (you)` : u.name}
              </span>
              <span>
                {delegated
                  ? "Passed it on"
                  : (score > 0 ? `${score} matching skill${score > 1 ? "s" : ""}` : u.expertise.slice(0, 2).join(", ")) +
                    (load !== null ? ` · ${load} open` : "")}
              </span>
            </button>
          ))}
          {offer.isError && <p className="error">{(offer.error as Error).message}</p>}
        </div>
      )}
    </div>
  );
}

function PlanDialog({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const [brief, setBrief] = useState("");
  const applyTask = useApplyTask();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const plan = useMutation({
    mutationFn: () => api.plan(projectId, brief),
    onSuccess: (tasks) => {
      (Array.isArray(tasks) ? tasks : []).forEach((t) => applyTask(t));
    },
  });
  return (
    <dialog ref={ref} className="dialog" onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          plan.mutate();
        }}
      >
        <h2>Plan from brief</h2>
        <p className="dialog-sub">Paste what the client asked for. The project manager agent turns it into backlog tasks with the expertise each needs.</p>
        <textarea
          rows={9}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          placeholder="e.g. Travellers must be able to change the date of a booking up to 24 hours before sailing. Show the price difference before they confirm. Send a new boarding pass."
          aria-label="Client brief"
          required
        />
        {plan.isSuccess && (
          <p className="ok">
            Added {Array.isArray(plan.data) ? plan.data.length : 0} tasks to the backlog.
          </p>
        )}
        {plan.isError && <p className="error">{(plan.error as Error).message}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => ref.current?.close()}>
            {plan.isSuccess ? "Close" : "Cancel"}
          </button>
          <button className="btn btn-primary" disabled={!brief.trim() || plan.isPending}>
            {plan.isPending ? "Planning…" : "Create tasks"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
