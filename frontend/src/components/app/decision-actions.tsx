import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Bot, CalendarClock, Check, ChevronsUpDown, CircleHelp, ClipboardList, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useAnswerDecision, useTask, useUsers } from "@/api/hooks";
import type { Decision } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CandidatePicker } from "./candidate-picker";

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
      className={cn("inline-flex shrink-0 items-center gap-1 rounded-sm text-13 text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2", className)}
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

// Options can be arbitrary agent suggestions. Only mark explicit positive/negative actions.
function optionIntent(option: string) {
  const value = option.trim().toLowerCase();
  if (["accept", "confirm", "approve", "allow", "yes"].includes(value)) return "positive";
  if (["decline", "reject", "deny", "no"].includes(value)) return "negative";
  return "neutral";
}

export function responseType({ options }: Decision) {
  if (!options.length) return "Written reply";
  const intents = options.map(optionIntent);
  return intents.length === 2 && intents.includes("positive") && intents.includes("negative") ? "Approval" : "Choice";
}

interface DecisionActionsProps {
  decision: Decision;
  /** "sm" (28px controls) in toasts, cards and popovers; "default" (32px) in the inbox detail. */
  size?: "sm" | "default";
  /** Called as soon as an answer is sent (the inbox updates optimistically). */
  onAnswered?: (answer: string) => void;
  /** Set by the live toast for its own copy, which must not count as "already on screen". */
  floating?: boolean;
  optionIcons?: boolean;
  className?: string;
}

/**
 * Everything needed to answer a decision, wherever it is shown (inbox, toast, Home, tree inspector, calendar):
 * its options as buttons, "Delegate" as a combobox with the best match first, or a free-text field when the
 * decision has no options. Answers are optimistic: the decision leaves the inbox at once and returns on failure.
 */
export function DecisionActions({ decision, size = "sm", onAnswered, floating = false, optionIcons, className }: DecisionActionsProps) {
  useOnScreen(decision.id, !floating);
  const qc = useQueryClient();
  const answer = useAnswerDecision(decision);
  const approval = optionIcons && responseType(decision) === "Approval";
  const draftKey = ["decisionDraft", decision.user_id, decision.id];
  const send = (a: string) => {
    if (answer.isPending) return;
    // The optimistic removal unmounts the form before the request settles. Per-call
    // mutate callbacks would never run; keep the draft until the server accepts it.
    void answer.mutateAsync(a).then(
      () => qc.removeQueries({ queryKey: draftKey, exact: true }),
      (error: Error) => toast.error("Could not send your answer", { description: error.message }),
    );
    onAnswered?.(a);
  };

  return (
    <div data-slot="decision-actions" className={cn("flex flex-col gap-2", className)}>
      {decision.options.length > 0 ? (
        <div className={cn("flex flex-wrap items-center gap-2", optionIcons && "[&>button]:min-h-9")}>
          {decision.options.map((o, i) => {
            if (o === "delegate") return <DelegatePicker key={o} decision={decision} size={size} disabled={answer.isPending} onPick={send} />;
            const intent = optionIcons ? optionIntent(o) : "neutral";
            const Icon = intent === "positive" ? Check : intent === "negative" ? X : null;
            const primary = approval ? intent === "positive" : i === 0 && intent !== "negative";
            return (
              <Button
                key={o}
                size={size}
                variant={primary ? "default" : "outline"}
                className={optionIcons ? "h-auto max-w-full py-2 text-left wrap-anywhere whitespace-normal" : undefined}
                disabled={answer.isPending}
                onClick={() => send(o)}
              >
                {Icon && <Icon aria-hidden />}
                {optionLabel(o)}
              </Button>
            );
          })}
        </div>
      ) : (
        <Reply key={decision.id} draftKey={draftKey} size={size} pending={answer.isPending} send={send} />
      )}
      {answer.isError && <p className="type-small text-destructive">{(answer.error as Error).message}</p>}
    </div>
  );
}

/** Session-only, shared by the inbox, task inspector, Home and toast. Never sent on refetch. */
function Reply({ draftKey, size, pending, send }: { draftKey: string[]; size: "sm" | "default"; pending: boolean; send(answer: string): void }) {
  const qc = useQueryClient();
  const { data: draft } = useQuery<string>({ queryKey: draftKey, queryFn: skipToken, gcTime: Infinity });
  const [text, setText] = useState(draft ?? "");
  const compact = size === "sm";
  return (
    <form
      className={cn("flex gap-2", compact ? "items-end" : "flex-col")}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) send(text.trim());
      }}
    >
      <Textarea
        rows={compact ? 1 : 3}
        value={text}
        readOnly={pending}
        onChange={(e) => {
          setText(e.target.value);
          qc.setQueryData(draftKey, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (!e.repeat) e.currentTarget.form?.requestSubmit();
        }}
        placeholder="Type your answer"
        aria-label="Answer"
        className={cn("min-w-0 resize-none bg-background", compact ? "max-h-[min(8rem,25dvh)] min-h-7 flex-1 py-[3px] text-13" : "max-h-[30dvh] min-h-24 [@media(max-height:32rem)]:min-h-12")}
      />
      <div className={cn("flex items-center justify-between gap-2", compact && "shrink-0")}>
        {!compact && <span className="text-xs text-muted-foreground">Enter to send · Shift + Enter for a new line</span>}
        <Button size={size} disabled={!text.trim() || pending}>Send</Button>
      </div>
    </form>
  );
}

/** "Delegate": hand the decision on. Auto-match first, then people in ranked order. */
function DelegatePicker({ decision, size, disabled, onPick }: { decision: Decision; size: "sm" | "default"; disabled: boolean; onPick: (answer: string) => void }) {
  const [open, setOpen] = useState(false);
  const users = useUsers();
  const skills = useTask(open ? decision.context.task_id : undefined).data?.required_expertise;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size={size} variant="outline" disabled={disabled} role="combobox" aria-label="Delegate" aria-expanded={open}>
          Delegate
          <ChevronsUpDown className="text-muted-foreground" strokeWidth={1.5} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] p-0 [&_[cmdk-list]]:max-h-[min(18rem,calc(var(--radix-popover-content-available-height)-3rem))]">
        <CandidatePicker
          taskId={decision.context.task_id}
          people={users.data ?? []}
          enabled={open}
          placeholder="Delegate to…"
          requiredExpertise={skills}
          auto={{ label: "Auto-match", hint: skills ? (skills.length ? "Skills, then workload" : "Fewest open tasks") : "Next candidate" }}
          excludeId={decision.user_id}
          onPick={(userId) => {
            setOpen(false);
            onPick(userId ? `delegate:${userId}` : "delegate");
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
