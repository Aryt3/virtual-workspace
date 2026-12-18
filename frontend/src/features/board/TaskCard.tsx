import { useDraggable, useDroppable } from "@dnd-kit/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, Ellipsis, Send, Sparkles, Trash2, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { firstName, useApplyTask } from "@/api/hooks";
import type { ID, RunStatus, Task, User } from "@/api/types";
import { NeedsYouBadge, StatusDot, UserAvatar, statusInfo } from "@/components/app";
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
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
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

/** What the agents on a task are doing, when it has a live run. */
export interface TaskAgents {
  status: RunStatus;
  /** Agents currently working or waiting. */
  agents: number;
  /** An agent is asking a person something. */
  asking: boolean;
  /** First name of the person being asked, when it is not me. */
  askingUser?: string;
}

interface CardProps {
  task: Task;
  users: Map<ID, User>;
  agents?: TaskAgents;
}

/** A card on the board: draggable, a drop target for ordering, and a link to its task. */
export function TaskCard({ task, users, agents, ghost }: CardProps & { ghost: boolean }) {
  const drag = useDraggable({ id: task.id });
  const drop = useDroppable({ id: `card:${task.id}` });
  const nav = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      {...drag.listeners}
      {...drag.attributes}
      aria-label={task.title}
      className={cn(
        "group/card relative cursor-pointer touch-none rounded-lg border bg-card outline-none transition-colors select-none hover:border-border-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        menuOpen && "border-border-strong",
        ghost && "opacity-40",
      )}
      onClick={() => nav(`/tasks/${task.id}`)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") nav(`/tasks/${task.id}`);
        else drag.listeners?.onKeyDown?.(e);
      }}
    >
      <TaskCardBody task={task} users={users} agents={agents} />
      {!ghost && <CardMenu task={task} users={users} open={menuOpen} onOpenChange={setMenuOpen} />}
    </div>
  );
}

/** The card's content, shared by the card in its column and the copy that follows the pointer during a drag. */
export function TaskCardBody({ task, users, agents }: CardProps) {
  const assignee = task.assignee_id ? users.get(task.assignee_id) : null;
  const offered = task.offered_to_id ? users.get(task.offered_to_id) : null;
  const tags = task.required_expertise.slice(0, 2);
  return (
    <div className="flex flex-col gap-2 p-3">
      <p className="type-title line-clamp-2 pr-5 [overflow-wrap:anywhere]">{task.title}</p>
      <div className="flex h-5 items-center gap-2">
        {agents && (
          <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-foreground-secondary">
            {/* When an agent is asking, the badge next to this carries the status. */}
            {!agents.asking && <StatusDot status={agents.status} />}
            <span className="tabular-nums">{agents.agents > 0 ? `${agents.agents} ${agents.agents === 1 ? "agent" : "agents"}` : statusInfo(agents.status).label}</span>
          </span>
        )}
        {agents?.asking && <NeedsYouBadge label={agents.askingUser ? `Needs ${agents.askingUser}` : "Needs you"} />}
        {task.offered_to_id && (
          <span className="type-meta inline-flex h-5 shrink-0 items-center rounded-md border border-status-attention-border px-1.5 text-status-attention-text">
            Offered to {offered ? firstName(offered) : "a teammate"}
          </span>
        )}
        {tags.length > 0 && !agents?.asking && <span className="min-w-0 truncate text-xs text-muted-foreground">{tags.join(" · ")}</span>}
        <UserAvatar user={assignee} size={20} className="ml-auto" />
      </div>
    </div>
  );
}

// ---- menu: Open, Offer to…, Assign, Delete ----------------------------------------------

function CardMenu({ task, users, open, onOpenChange }: { task: Task; users: Map<ID, User>; open: boolean; onOpenChange(open: boolean): void }) {
  const nav = useNavigate();
  const me = useMe();
  const applyTask = useApplyTask();
  const [offerOpen, setOfferOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const next = useRef<"offer" | "delete" | null>(null); // what to open once the menu has closed and released focus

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
    // Menus render in a portal, but React events still bubble to the card: keep them from opening or dragging it.
    <div
      className="absolute top-2 right-2"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Popover open={offerOpen} onOpenChange={setOfferOpen}>
        <DropdownMenu open={open} onOpenChange={onOpenChange}>
          <PopoverAnchor asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Actions for ${task.title}`}
                className={cn(
                  "bg-card text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 hover:bg-accent [&_svg]:size-4!",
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
              if (then === "offer") setOfferOpen(true);
              else setConfirmDelete(true);
            }}
          >
            <DropdownMenuItem onSelect={() => nav(`/tasks/${task.id}`)}>
              <ArrowUpRight strokeWidth={1.5} />
              Open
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
        <PopoverContent align="start" className="w-80 p-0">
          <OfferPicker task={task} users={users} onDone={() => setOfferOpen(false)} />
        </PopoverContent>
      </Popover>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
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
    </div>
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
  const candidates = useQuery({
    queryKey: ["candidates", task.id],
    queryFn: () => api.candidates(task.id),
    staleTime: 0,
    retry: false,
  });
  // Until the ranking arrives (or if it cannot be had), rank by matching skills here.
  const ranked = candidates.data
    ? candidates.data.map((c) => ({ user: c.user, overlap: c.overlap, load: c.open_tasks as number | null, delegated: c.delegated }))
    : [...users.values()]
        .map((user) => ({ user, overlap: user.expertise.filter((x) => task.required_expertise.includes(x)).length, load: null as number | null, delegated: false }))
        .sort((a, b) => b.overlap - a.overlap);

  return (
    <Command>
      <CommandInput placeholder="Offer to…" />
      <CommandList>
        <CommandEmpty>Nobody by that name.</CommandEmpty>
        <CommandGroup>
          <CommandItem value="auto-match best" disabled={offer.isPending} onSelect={() => offer.mutate(undefined)}>
            <span className="flex size-5 items-center justify-center rounded-full bg-brand-subtle text-brand">
              <Sparkles className="size-3 text-brand!" strokeWidth={1.5} />
            </span>
            <span className="flex-1">Auto-match</span>
            <span className="text-xs text-muted-foreground">Best fit by expertise</span>
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="People">
          {ranked.map(({ user, overlap, load, delegated }) => (
            <CommandItem
              key={user.id}
              value={`${user.name} ${user.expertise.join(" ")}`}
              disabled={offer.isPending || delegated}
              onSelect={() => offer.mutate(user.id)}
            >
              <UserAvatar user={user} size={20} />
              <span className="min-w-0 flex-1 truncate">{user.id === me.id ? `${user.name} (you)` : user.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {delegated
                  ? "Passed it on"
                  : [overlap > 0 ? `${overlap} matching` : null, load !== null ? `${load} open` : null].filter(Boolean).join(" · ") ||
                    user.expertise.slice(0, 2).join(", ")}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
