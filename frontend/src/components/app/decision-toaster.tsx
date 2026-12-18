import { X } from "lucide-react";
import { toast } from "sonner";
import type { Decision } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useLive } from "@/live/useLive";
import { DecisionActions, DecisionContextLink, decisionKind } from "./decision-actions";

/**
 * Mounted once in the shell. When a decision arrives for the signed-in user it shows up as a toast that can be
 * answered on the spot; the toast goes away when the decision is answered anywhere (here, the inbox, by phone).
 */
export function DecisionToaster({ userId }: { userId: string }) {
  useLive([`user:${userId}`], (e) => {
    if (e.type === "decision.requested" && e.data.user_id === userId && e.data.status === "pending") {
      const decision = e.data;
      toast.custom((id) => <DecisionToast decision={decision} onDone={() => toast.dismiss(id)} />, {
        id: `decision:${decision.id}`,
        duration: 20_000,
      });
    }
    if (e.type === "decision.answered" && e.data.user_id === userId) toast.dismiss(`decision:${e.data.id}`);
  });
  return null;
}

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
        <DecisionActions decision={decision} onAnswered={onDone} className="min-w-0 flex-1" />
        <span onClick={onDone}>
          <DecisionContextLink decision={decision} className="shrink-0 pb-1" />
        </span>
      </div>
    </div>
  );
}
