import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bot, CalendarClock, ChevronsUpDown, CircleHelp, ClipboardList, Sparkles, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { firstName, useAnswerDecision, useUsers } from "@/api/hooks";
import type { Decision } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { UserAvatar } from "./user-avatar";

// ---- what a decision is about ---------------------------------------------------

const KINDS: Record<string, { label: string; icon: LucideIcon }> = {
  task_offer: { label: "Task offer", icon: ClipboardList },
  agent_blocked: { label: "Agent needs input", icon: Bot },
  meeting_confirm: { label: "Meeting", icon: CalendarClock },
};

/** Label and icon for a decision kind (task offer, agent blocked, meeting). */
export function decisionKind(kind: string): { label: string; icon: LucideIcon } {
  return KINDS[kind] ?? { label: kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), icon: CircleHelp };
}

/** Where the decision came from, as a link: the task it is about, or the meeting. Null when it has neither. */
export function decisionContext(d: Decision): { label: string; to: string } | null {
  if (d.context.task_id) return { label: "Open task", to: `/tasks/${d.context.task_id}` };
  if (d.context.meeting_id) return { label: "Open meeting", to: `/meetings?meeting=${d.context.meeting_id}` };
  return null;
}

export function DecisionContextLink({ decision, className }: { decision: Decision; className?: string }) {
  const ctx = decisionContext(decision);
  if (!ctx) return null;
  return (
    <Link
      to={ctx.to}
      data-slot="decision-context"
      className={cn("inline-flex items-center gap-1 text-13 text-brand underline-offset-4 hover:underline", className)}
    >
      {ctx.label}
      <ArrowRight className="size-3.5" strokeWidth={1.5} aria-hidden />
    </Link>
  );
}

// ---- which decisions are on screen ---------------------------------------------
// Every mounted DecisionActions registers its decision here, so the live toast can stay away from a question
// that is already open in front of the user (the meeting banner, the task inspector, the inbox detail).

const onScreen = new Map<string, number>();
const shownListeners = new Set<(decisionId: string) => void>();

/** True while this decision can be answered somewhere on the page (the toast itself does not count). */
export function decisionOnScreen(decisionId: string): boolean {
  return (onScreen.get(decisionId) ?? 0) > 0;
}

/** Call `listener` whenever a decision gets its answer controls on the page. Returns the unsubscribe. */
export function onDecisionShown(listener: (decisionId: string) => void): () => void {
  shownListeners.add(listener);
  return () => shownListeners.delete(listener);
}

function useOnScreen(decisionId: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    onScreen.set(decisionId, (onScreen.get(decisionId) ?? 0) + 1);
    shownListeners.forEach((l) => l(decisionId));
    return () => {
      const left = (onScreen.get(decisionId) ?? 1) - 1;
      if (left > 0) onScreen.set(decisionId, left);
      else onScreen.delete(decisionId);
    };
  }, [decisionId, enabled]);
}

// ---- answering -------------------------------------------------------------------

const OPTION_LABEL: Record<string, string> = {
  accept: "Accept",
  delegate: "Delegate",
  confirm: "Confirm",
  decline: "Decline",
};
const optionLabel = (o: string) => OPTION_LABEL[o] ?? o.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

interface DecisionActionsProps {
  decision: Decision;
  /** "sm" (28px controls) in toasts, cards and popovers; "default" (32px) in the inbox detail. */
  size?: "sm" | "default";
  /** Called as soon as an answer is sent (the inbox updates optimistically). */
  onAnswered?: (answer: string) => void;
  /** Set by the live toast for its own copy, which must not count as "already on screen". */
  floating?: boolean;
  className?: string;
}

/**
 * Everything needed to answer a decision, wherever it is shown (inbox, toast, Home, tree inspector, calendar):
 * its options as buttons, "Delegate" as a combobox with the best match first, or a free-text field when the
 * decision has no options. Answers are optimistic: the decision leaves the inbox at once and returns on failure.
 */
export function DecisionActions({ decision, size = "sm", onAnswered, floating = false, className }: DecisionActionsProps) {
  useOnScreen(decision.id, !floating);
  const answer = useAnswerDecision(decision);
  const [text, setText] = useState("");
  const send = (a: string) => {
    answer.mutate(a);
    onAnswered?.(a);
  };

  return (
    <div data-slot="decision-actions" className={cn("flex flex-col gap-2", className)}>
      {decision.options.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {decision.options.map((o, i) =>
            o === "delegate" ? (
              <DelegatePicker key={o} decision={decision} size={size} disabled={answer.isPending} onPick={send} />
            ) : (
              <Button key={o} size={size} variant={i === 0 ? "default" : "outline"} disabled={answer.isPending} onClick={() => send(o)}>
                {optionLabel(o)}
              </Button>
            ),
          )}
        </div>
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) send(text.trim());
          }}
        >
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type your answer"
            aria-label="Answer"
            className={cn("min-w-0 flex-1", size === "sm" && "h-7 text-13")}
          />
          <Button size={size} disabled={!text.trim() || answer.isPending}>
            Send
          </Button>
        </form>
      )}
      {answer.isError && <p className="type-small text-destructive">{(answer.error as Error).message}</p>}
    </div>
  );
}

/** "Delegate": hand the decision on. Best match (the backend picks) first, then people in ranked order. */
function DelegatePicker({ decision, size, disabled, onPick }: { decision: Decision; size: "sm" | "default"; disabled: boolean; onPick: (answer: string) => void }) {
  const [open, setOpen] = useState(false);
  const users = useUsers();
  const taskId = decision.context.task_id;
  // The backend's ranking for this task (skills, then load) and who already passed it on.
  const candidates = useQuery({
    queryKey: ["candidates", taskId],
    queryFn: () => api.candidates(taskId!),
    enabled: open && !!taskId,
    staleTime: 0,
    retry: false,
  });
  const people = candidates.data
    ? candidates.data.map((c) => ({ user: c.user, overlap: c.overlap, open: c.open_tasks as number | null, delegated: c.delegated }))
    : (users.data ?? []).map((user) => ({ user, overlap: 0, open: null as number | null, delegated: false }));
  const others = people.filter((p) => p.user.id !== decision.user_id);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size={size} variant="outline" disabled={disabled} role="combobox" aria-expanded={open}>
          Delegate
          <ChevronsUpDown className="text-muted-foreground" strokeWidth={1.5} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder="Delegate to…" />
          <CommandList>
            <CommandEmpty>Nobody by that name.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="best match"
                onSelect={() => {
                  setOpen(false);
                  onPick("delegate");
                }}
              >
                <span className="flex size-5 items-center justify-center rounded-full bg-brand-subtle text-brand">
                  <Sparkles className="size-3" strokeWidth={1.5} />
                </span>
                <span className="flex-1">Best match</span>
                <span className="text-xs text-muted-foreground">Next by expertise</span>
              </CommandItem>
            </CommandGroup>
            <CommandGroup heading="People">
              {others.map(({ user, overlap, open: load, delegated }) => (
                <CommandItem
                  key={user.id}
                  value={`${user.name} ${user.expertise.join(" ")}`}
                  disabled={delegated}
                  onSelect={() => {
                    setOpen(false);
                    onPick(`delegate:${user.id}`);
                  }}
                >
                  <UserAvatar user={user} size={20} />
                  <span className="min-w-0 flex-1 truncate">{user.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {delegated
                      ? `${firstName(user)} passed`
                      : [overlap > 0 ? `${overlap} matching` : null, load !== null ? `${load} open` : null].filter(Boolean).join(" · ") ||
                        user.expertise.slice(0, 2).join(", ")}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
