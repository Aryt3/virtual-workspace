import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Check, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { api } from "@/api/client";
import type { ID, Run } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface Draft {
  text: string;
  pending?: boolean;
  sentAt?: number;
  error?: string;
  failed?: string;
}

/** Only in memory, scoped to this viewer and attempt. The session clears the query cache on sign-out. */
export function MessageLead({ run, viewerId }: { run: Run; viewerId: ID }) {
  const client = useQueryClient();
  const key = ["leadMessage", viewerId, run.id] as const;
  const { data: draft = { text: "" } } = useQuery<Draft>({
    queryKey: key,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  // A controlled input needs synchronous edits. Also save them for navigation during a send.
  const [text, setText] = useState(draft.text);
  const update = (patch: Partial<Draft>) =>
    client.setQueryData<Draft>(key, (prev) => prev || patch.text !== undefined ? { text: "", ...prev, ...patch } : undefined);
  const send = useMutation({
    mutationFn: (message: string) => api.runMessage(run.id, message.trim()),
    onSuccess: () => update({ pending: false, sentAt: Date.now() }),
    onError: (error, message) => update({ pending: false, error: error.message || "Try again.", failed: message }),
  });

  // Restore a failed send for editing, unless there's a follow-up. In that case keep both separately.
  useLayoutEffect(() => {
    if (!draft.failed || text) return;
    setText(draft.failed);
    update({ text: draft.failed, failed: undefined });
  }, [draft.failed, text]);
  useEffect(() => {
    if (!draft.sentAt) return;
    const timer = window.setTimeout(() => update({ sentAt: undefined }), draft.sentAt + 5000 - Date.now());
    return () => window.clearTimeout(timer);
  }, [draft.sentAt]);

  function submit(retry = false) {
    const current = client.getQueryData<Draft>(key);
    const message = retry ? current?.failed : text;
    if (!current || current.pending || (!retry && current.failed) || !message?.trim()) return;
    // Clear only the submitted draft, immediately. Acknowledgements never modify subsequent typing.
    if (!retry) setText("");
    client.setQueryData<Draft>(key, { text: retry ? text : "", pending: true });
    send.mutate(message);
  }

  const hint = run.status === "done" ? "Sending restarts the lead agent." :
    run.status === "paused" ? "The lead reads it when the run resumes." : "The lead reads it after its current step.";
  return (
    <form
      className="shrink-0 border-t bg-subtle p-3 [@container(height<28rem)]:p-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {draft.error && (
        <div role="alert" className="mb-2 flex max-h-[23cqh] items-start gap-2 overflow-y-auto wrap-anywhere [scrollbar-width:thin]">
          <div className="type-small min-w-0 flex-1">
            <p className="text-status-failed">Not sent. {draft.error}</p>
            {draft.failed && <p className="whitespace-pre-wrap text-foreground-secondary">{draft.failed}</p>}
          </div>
          {draft.failed && (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => submit(true)}>Retry</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => update({ error: undefined, failed: undefined })}>Discard</Button>
            </>
          )}
        </div>
      )}
      <div className="rounded-lg border border-border-strong bg-background transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/15 [@container(height<28rem)]:flex [@container(height<28rem)]:flex-wrap">
        <Textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            update({ text: e.target.value, sentAt: undefined, error: draft.failed ? draft.error : undefined });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!e.repeat) submit();
            }
          }}
          rows={1}
          aria-label="Message the lead agent"
          placeholder="Message the lead agent…"
          className="max-h-[clamp(2.5rem,18cqh,8rem)] min-h-0 min-w-0 resize-none border-0 px-3 pt-2 pb-0 shadow-none focus-visible:border-0 focus-visible:ring-0 [@container(height<28rem)]:flex-1 [@container(height<28rem)]:py-2.5"
        />
        <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-3 [@container(height<28rem)]:contents">
          <span
            role="status"
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground",
              "[@container(height<28rem)]:order-last [@container(height<28rem)]:flex-none [@container(height<28rem)]:basis-full [@container(height<28rem)]:px-3 [@container(height<28rem)]:pb-1.5",
              !draft.pending && !draft.sentAt && run.status !== "done" && run.status !== "paused" && "[@container(height<28rem)]:sr-only",
            )}
          >
            {draft.pending ? "Sending to the lead agent…" : draft.sentAt ? (
              <><Check className="size-3.5 text-status-done" strokeWidth={2} aria-hidden />Sent to the lead agent</>
            ) : hint}
          </span>
          <Button
            type="submit"
            size="icon-sm"
            className="[@container(height<28rem)]:m-1.5 [@container(height<28rem)]:self-end"
            disabled={!text.trim() || draft.pending || !!draft.failed}
            aria-label="Send to the lead agent"
          >
            {draft.pending ? <LoaderCircle className="animate-spin" strokeWidth={1.5} /> : <ArrowUp strokeWidth={2} />}
          </Button>
        </div>
      </div>
    </form>
  );
}
