import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Decision } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useLive } from "@/live/useLive";
import { DecisionActions, DecisionContextLink, decisionKind, decisionOnScreen, onDecisionShown } from "./decision-actions";

/**
 * Mounted once in the shell. When a decision arrives for the signed-in user it shows up as a toast that can be
 * answered on the spot; the toast goes away when the decision is answered anywhere (here, the inbox, by phone).
 * A decision that is already open on the page (a mounted `DecisionActions`) gets no toast: it would only
 * cover what the user is looking at.
 */
export function DecisionToaster({ userId }: { userId: string }) {
  // The page learns of the decision from the same event, so give it a moment to render before deciding.
  const waiting = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const cancel = (decisionId: string) => {
    clearTimeout(waiting.current.get(decisionId));
    waiting.current.delete(decisionId);
    toast.dismiss(`decision:${decisionId}`);
  };
  // Opened on the page while its toast is up (the user went to it): the toast has done its job.
  useEffect(() => onDecisionShown(cancel), []);
  useEffect(() => {
    const timers = waiting.current;
    return () => timers.forEach((t) => clearTimeout(t));
  }, []);

  useLive([`user:${userId}`], (e) => {
    if (e.type === "decision.requested" && e.data.user_id === userId && e.data.status === "pending") {
      const decision = e.data;
      clearTimeout(waiting.current.get(decision.id));
      waiting.current.set(
        decision.id,
        setTimeout(() => {
          waiting.current.delete(decision.id);
          if (decisionOnScreen(decision.id)) return;
          toast.custom((id) => <DecisionToast decision={decision} onDone={() => toast.dismiss(id)} />, {
            id: `decision:${decision.id}`,
            duration: 20_000,
          });
        }, TOAST_DELAY_MS),
      );
    }
    if (e.type === "decision.answered" && e.data.user_id === userId) cancel(e.data.id);
  });
  return null;
}

const TOAST_DELAY_MS = 300;

export function DecisionToast({ decision, onDone }: { decision: Decision; onDone: () => void }) {
  const kind = decisionKind(decision.kind);
  const Icon = kind.icon;
  return (
    <div
      data-slot="decision-toast"
      role="alert"
      className="w-[356px] rounded-lg border border-l-2 border-l-status-attention bg-popover p-3 text-popover-foreground shadow-md"
    >
      <div className="flex items-center gap-2">
        <Icon className="size-4 text-status-attention" strokeWidth={1.5} aria-hidden />
        <span className="type-meta flex-1 text-status-attention-text">{kind.label}</span>
        <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onDone} className="text-muted-foreground">
          <X strokeWidth={1.5} />
        </Button>
      </div>
      <p className="mt-1.5 line-clamp-3 text-sm">{decision.question}</p>
      <div className="mt-3 flex items-end justify-between gap-3">
        <DecisionActions decision={decision} onAnswered={onDone} floating className="min-w-0 flex-1" />
        <span onClick={onDone}>
          <DecisionContextLink decision={decision} className="shrink-0 pb-1" />
        </span>
      </div>
    </div>
  );
}
