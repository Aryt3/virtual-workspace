import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useMutation } from "@tanstack/react-query";
import { ArrowUpRight, Bot, Check, Ellipsis, PencilLine, Send, Trash2, UserRound } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { firstName, useApplyTask } from "@/api/hooks";
import type { ID, RunStatus, Task, User } from "@/api/types";
import { CandidatePicker, Digits, StatusDot, UserAvatar, statusInfo } from "@/components/app";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { TaskDetails } from "./TaskDetails";

/** What the agents on a task are doing, when it has a live run. */
export interface TaskAgents {
  status: RunStatus;
  /** Agents currently working or waiting. */
  agents: number;
  needsViewer: boolean;
}

export function cardSurface(agents?: TaskAgents) {
  if (agents?.needsViewer) {
    return "border-status-attention/75 bg-status-attention-subtle hover:border-status-attention";
  }
  if (agents?.status === "waiting") {
    return "border-status-attention-border bg-status-attention-subtle hover:border-status-attention/70";
  }
  if (agents?.status === "starting" || agents?.status === "running") {
    return "border-brand/25 bg-brand-subtle/70 hover:border-brand/55";
  }
  return "bg-card hover:border-placeholder hover:bg-subtle";
}

interface CardProps {
  task: Task;
  users: Map<ID, User>;
  agents?: TaskAgents;
}

/** A card on the board: draggable, a drop target for ordering, and a link to its task. */
export function TaskCard({ task, users, agents, ghost, moving }: CardProps & { ghost: boolean; moving: boolean }) {
  const drag = useDraggable({ id: task.id, disabled: moving });
  const drop = useDroppable({ id: `card:${task.id}` });
  const [menuOpen, setMenuOpen] = useState(false);
  const metadataId = useId();
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      className={cn(
        "group/card relative rounded-lg border transition-colors select-none has-[a:focus-visible]:border-ring has-[a:focus-visible]:ring-[3px] has-[a:focus-visible]:ring-ring/25",
        cardSurface(agents),
        menuOpen && "border-border-strong",
        ghost && "opacity-30",
      )}
    >
      <Link
        to={`/tasks/${task.id}`}
        draggable={false}
        ref={drag.setActivatorNodeRef}
        {...drag.listeners}
        className="block rounded-lg outline-none [-webkit-touch-callout:none]"
        aria-label={task.title}
        aria-describedby={`${metadataId} ${drag.attributes["aria-describedby"]}`}
        title={task.title}
        onClick={(e) => { if (ghost) e.preventDefault(); }}
      >
        <TaskCardBody task={task} users={users} agents={agents} metadataId={metadataId} />
      </Link>
      {!ghost && !moving && <CardMenu task={task} users={users} agents={agents} open={menuOpen} onOpenChange={setMenuOpen} />}
    </div>
  );
}

/** On a phone the In progress lane may be several swipes away. Save the pulse
 * for the first time the badge comes into view, not every time it scrolls by. */
function holdPulseUntilVisible(badge: HTMLSpanElement | null) {
  if (!badge || !window.IntersectionObserver) return;
  badge.style.animationPlayState = "paused";
  const observer = new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio < 0.5) return;
    badge.style.removeProperty("animation-play-state");
    observer.disconnect();
  }, { threshold: 0.5 });
  observer.observe(badge);
  return () => {
    observer.disconnect();
    badge.style.removeProperty("animation-play-state");
  };
}

/** The card's content, shared by the card in its column and the copy that follows the pointer during a drag. */
export function TaskCardBody({ task, users, agents, metadataId }: CardProps & { metadataId?: string }) {
  const me = useMe();
  const assignee = task.assignee_id ? users.get(task.assignee_id) : null;
  const offered = task.offered_to_id ? users.get(task.offered_to_id) : null;
  const tags = task.required_expertise.slice(0, 2);
  const waiting = agents?.status === "waiting";
  const label = agents && (waiting ? (agents.needsViewer ? "Needs you" : "Needs input") : statusInfo(agents.status).label);
  const count = agents?.agents ? `${agents.agents} ${agents.agents === 1 ? "agent" : "agents"}` : null;
  return (
    <div className="@container/card flex flex-col gap-3 px-2.5 py-3 @max-[70rem]/board:gap-2 @max-[70rem]/board:px-2">
      {/* Reserve the action button's width on the first line only. */}
      <p className={cn(
        "type-title line-clamp-2 min-h-10 wrap-anywhere before:float-right before:h-5 before:w-5 before:content-[''] pointer-coarse:before:w-6",
        "@max-[11rem]/card:line-clamp-3 @max-[11rem]/card:min-h-15",
        task.status === "done" && "text-foreground-secondary",
      )}>{task.title}</p>
      <div id={metadataId} className="flex min-h-5 items-end gap-2 @max-[11rem]/card:gap-1">
        <div className="type-meta flex min-w-0 flex-col gap-1 leading-5">
          {agents && (
            <span className={cn(
              "flex flex-wrap items-center gap-x-1 @max-[10.5rem]/card:gap-x-0.5",
              waiting ? "text-status-attention-text" : agents.status === "paused" ? "text-muted-foreground" : "text-brand",
            )}>
              <span
                ref={agents.needsViewer && metadataId ? holdPulseUntilVisible : undefined}
                className={cn(
                  "inline-flex items-center gap-1 @max-[10.5rem]/card:gap-0.5",
                  agents.needsViewer && "needs-you-marker rounded-md px-1.5",
                  agents.needsViewer && metadataId && "question-indicator",
                )}
              >
                <StatusDot status={agents.status} label={label} />
                {label}
              </span>
              {count && (
                <span className="inline-flex items-center gap-1 whitespace-nowrap text-foreground-secondary" title={`${count} active`}>
                  <span className={cn(agents.needsViewer && "@max-[11.5rem]/card:sr-only")}>· <Digits>{count}</Digits></span>
                  {agents.needsViewer && (
                    <span aria-hidden className="ml-1 hidden items-center gap-1 @max-[11.5rem]/card:inline-flex">
                      <Bot className="size-3.5" /><Digits>{String(agents.agents)}</Digits>
                    </span>
                  )}
                </span>
              )}
            </span>
          )}
          {task.offered_to_id && (
            <span className="flex items-center gap-1.5 text-status-attention-text" title={`Offered to ${offered?.name ?? "a teammate"}`}>
              <Send className="size-3.5 shrink-0" strokeWidth={1.5} />
              <span className="truncate">Offered to {me.id === task.offered_to_id ? "you" : offered ? firstName(offered) : "a teammate"}</span>
            </span>
          )}
          {!agents && !task.offered_to_id && tags.length > 0 && (
            <span className="truncate text-muted-foreground" title={task.required_expertise.join(", ")}>{tags.join(" · ")}</span>
          )}
        </div>
        <UserAvatar user={assignee} size={20} className="ml-auto" />
      </div>
    </div>
  );
}

// ---- menu: Open, Edit details, Offer to…, Assign, Delete ------------------------------

function CardMenu({ task, users, agents, open, onOpenChange }: CardProps & { open: boolean; onOpenChange(open: boolean): void }) {
  const nav = useNavigate();
  const me = useMe();
  const applyTask = useApplyTask();
  const [offerOpen, setOfferOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const next = useRef<"edit" | "offer" | "delete" | null>(null); // release menu focus before opening the next surface

  const assign = useMutation({
    mutationFn: (assignee_id: ID | null) => api.patchTask(task.id, { assignee_id }),
    onSuccess: (t) => applyTask(t),
    onError: () => toast.error("Could not change the assignee."),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTask(task.id),
    onSuccess: () => applyTask(task, true),
    onError: () => toast.error("Could not delete the task."),
  });

  const people = [...users.values()].sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id) || a.name.localeCompare(b.name));
  const active = open || offerOpen;

  return (
    <>
      {!agents && !task.offered_to_id && !task.required_expertise.length && (
        <Button
          size="xs"
          variant="ghost"
          className="absolute bottom-2.5 left-1 text-muted-foreground pointer-coarse:bottom-1.5 pointer-coarse:h-8"
          aria-label={`Add details to ${task.title}`}
          title="Add a description, expertise or assignee"
          onClick={() => setEditing(true)}
        >
          <PencilLine strokeWidth={1.5} />
          {task.description ? "Edit details" : "Add details"}
        </Button>
      )}
      <Popover open={offerOpen} onOpenChange={setOfferOpen}>
        <DropdownMenu open={open} onOpenChange={onOpenChange}>
          <PopoverAnchor asChild>
            <DropdownMenuTrigger asChild>
              <Button
                ref={trigger}
                variant="ghost"
                size="icon-sm"
                aria-label={`Actions for ${task.title}`}
                className={cn(
                  "absolute top-1.5 right-1 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 pointer-coarse:size-8 pointer-coarse:opacity-100",
                  active && "bg-accent opacity-100",
                )}
              >
                <Ellipsis strokeWidth={1.5} />
              </Button>
            </DropdownMenuTrigger>
          </PopoverAnchor>
          <DropdownMenuContent
            align="start"
            className="w-48"
            onCloseAutoFocus={(e) => {
              const then = next.current;
              next.current = null;
              if (!then) return;
              e.preventDefault(); // focus goes to what opens next, not back to the trigger
              if (then === "edit") setEditing(true);
              else if (then === "offer") setOfferOpen(true);
              else setConfirmDelete(true);
            }}
          >
            <DropdownMenuItem onSelect={() => nav(`/tasks/${task.id}`)}>
              <ArrowUpRight strokeWidth={1.5} />
              Open
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => (next.current = "edit")}>
              <PencilLine strokeWidth={1.5} />
              Edit details
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => (next.current = "offer")}>
              <Send strokeWidth={1.5} />
              Offer to…
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="gap-2 [&>svg:first-child]:size-4 [&>svg:first-child]:text-muted-foreground">
                <UserRound strokeWidth={1.5} />
                Assign
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-56">
                {people.map((u) => (
                  <DropdownMenuItem key={u.id} onSelect={() => assign.mutate(u.id)}>
                    <UserAvatar user={u} size={20} />
                    <span className="min-w-0 flex-1 truncate">{u.id === me.id ? `${u.name} (you)` : u.name}</span>
                    {task.assignee_id === u.id && <Check className="text-brand" strokeWidth={1.5} />}
                  </DropdownMenuItem>
                ))}
                {task.assignee_id && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => assign.mutate(null)}>
                      <UserAvatar user={null} size={20} />
                      Unassign
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => (next.current = "delete")}>
              <Trash2 strokeWidth={1.5} />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <PopoverContent
          align="start"
          collisionPadding={12}
          className="w-80 max-w-[calc(100vw-2rem)] p-0 [&_[data-slot=command-list]]:max-h-[min(18rem,var(--radix-popover-content-available-height)-2.5rem)]"
          onCloseAutoFocus={(e) => { e.preventDefault(); trigger.current?.focus(); }}
        >
          <OfferPicker task={task} users={users} onDone={() => setOfferOpen(false)} />
        </PopoverContent>
      </Popover>

      {editing && <TaskDetails task={task} open onOpenChange={setEditing} restoreFocus={() => trigger.current?.focus()} />}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-auto wrap-anywhere">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this task?</AlertDialogTitle>
            <AlertDialogDescription>“{task.title}” leaves the board for everyone. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
              Delete task
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Offer the task to someone: the backend's ranking (skills, then load), with Auto-match first. */
function OfferPicker({ task, users, onDone }: { task: Task; users: Map<ID, User>; onDone(): void }) {
  const me = useMe();
  const applyTask = useApplyTask();
  const offer = useMutation({
    // In-app only: never pass sms/call channels from here.
    mutationFn: (user_id?: ID) => api.offer(task.id, user_id ? { user_id } : {}),
    onSuccess: (r) => {
      applyTask(r.task);
      const to = r.task.offered_to_id ? users.get(r.task.offered_to_id) : null;
      toast.success(to ? `Offered to ${to.id === me.id ? "you" : firstName(to)}` : "Offer sent");
      onDone();
    },
    onError: (e) => toast.error((e as Error).message || "Could not send the offer."),
  });
  return (
    <CandidatePicker
      taskId={task.id}
      people={[...users.values()]}
      requiredExpertise={task.required_expertise}
      placeholder="Offer to…"
      auto={{
        label: "Auto-match",
        hint: task.required_expertise.length ? "Skills, then workload" : "Fewest open tasks",
      }}
      meId={me.id}
      disabled={offer.isPending}
      onPick={(userId) => offer.mutate(userId ?? undefined)}
    />
  );
}
