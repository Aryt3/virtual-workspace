import { useMutation } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { useApplyTask } from "@/api/hooks";
import type { ID } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

/** Paste the client's brief; the project manager turns it into backlog tasks with the expertise each needs. */
export function PlanDialog({ projectId, open, onOpenChange }: { projectId: ID; open: boolean; onOpenChange(open: boolean): void }) {
  const [brief, setBrief] = useState("");
  const applyTask = useApplyTask();
  const plan = useMutation({
    mutationFn: () => api.plan(projectId, brief.trim()),
    onSuccess: (tasks) => {
      const made = Array.isArray(tasks) ? tasks : [];
      made.forEach((t) => applyTask(t));
      toast.success(made.length === 1 ? "Added 1 task to the backlog" : `Added ${made.length} tasks to the backlog`);
      setBrief("");
      onOpenChange(false);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (plan.isPending) return; // planning takes a moment; do not lose it to a stray click
        if (!next) plan.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl" showCloseButton={!plan.isPending}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (brief.trim() && !plan.isPending) plan.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Plan from brief</DialogTitle>
            <DialogDescription>Paste what the client asked for. The project manager turns it into backlog tasks and notes the expertise each one needs.</DialogDescription>
          </DialogHeader>
          <Textarea
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            disabled={plan.isPending}
            rows={9}
            autoFocus
            aria-label="Client brief"
            placeholder="Travellers must be able to change the date of a booking up to 24 hours before sailing. Show the price difference before they confirm. Send a new boarding pass."
            className="max-h-80 min-h-[min(12rem,36dvh)] resize-none"
          />
          {plan.isError && <p className="type-small text-destructive">Planning did not finish. Your brief is still here; try again.</p>}
          <DialogFooter className="items-center">
            {plan.isPending && <p className="type-small mr-auto text-muted-foreground">Reading the brief. This can take a minute.</p>}
            <Button type="button" variant="outline" disabled={plan.isPending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={!brief.trim() || plan.isPending}>
              {plan.isPending && <LoaderCircle className="animate-spin" strokeWidth={1.5} />}
              {plan.isPending ? "Planning" : "Create tasks"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
