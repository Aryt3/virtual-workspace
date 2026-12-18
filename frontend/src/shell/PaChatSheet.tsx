import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ArrowUp, Bot } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { firstName, keys } from "@/api/hooks";
import type { ID } from "@/api/types";
import { EmptyState, formatTime, UserAvatar } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentProject, useMe } from "@/session";

interface Line {
  who: "me" | "pa";
  text: string;
  at: string;
  meetingIds?: ID[];
}

const PA_KIND_LABEL: Record<string, string> = { builtin: "Built-in assistant", dots: "Dots", grok: "Grok" };

/** Talk to your own PA from anywhere (⌘J). The conversation lives for the session, not just while the sheet is open. */
export function PaChatSheet({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const me = useMe();
  const qc = useQueryClient();
  const { project } = useCurrentProject();
  const [log, setLog] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);

  const send = useMutation({
    mutationFn: (msg: string) => api.paChat(msg, project?.id),
    onMutate: (msg) => setLog((l) => [...l, { who: "me", text: msg, at: new Date().toISOString() }]),
    onSuccess: (r) => {
      setLog((l) => [...l, { who: "pa", text: r.reply, at: r.at ?? new Date().toISOString(), meetingIds: r.meeting_ids }]);
      // The PA may have started meetings; their live events arrive too, this makes sure the lists have them.
      if (r.meeting_ids?.length) {
        qc.invalidateQueries({ queryKey: ["meetings"] });
        qc.invalidateQueries({ queryKey: keys.channels(me.id) });
      }
    },
  });

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [log.length, send.isPending, open]);

  const submit = () => {
    const msg = text.trim();
    if (!msg || send.isPending) return;
    send.mutate(msg);
    setText("");
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[420px] gap-0 rounded-l-xl sm:max-w-[420px]">
        <SheetHeader className="flex-row items-center gap-3 border-b p-4">
          <UserAvatar user={me} size={28} pa />
          <div className="min-w-0">
            <SheetTitle>{firstName(me)}'s PA</SheetTitle>
            <SheetDescription className="text-xs">{PA_KIND_LABEL[me.pa_kind] ?? me.pa_kind} · Shares free slots only</SheetDescription>
          </div>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {log.length === 0 ? (
            <EmptyState icon={Bot} title="Ask your PA" description="Ask about your free time, or have it set up a meeting with the team." />
          ) : (
            <ol className="flex flex-col gap-4 p-4">
              {log.map((l, i) => (
                <li key={i} className="flex gap-2.5">
                  <UserAvatar user={me} size={20} pa={l.who === "pa"} className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-13 font-medium">{l.who === "pa" ? "Your PA" : "You"}</span>
                      <time dateTime={l.at} className="font-mono text-xs text-muted-foreground">
                        {formatTime(l.at)}
                      </time>
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{l.text}</p>
                    {l.meetingIds?.map((id) => (
                      <Link key={id} to={`/meetings?meeting=${id}`} onClick={() => onOpenChange(false)} className="mt-1 inline-flex items-center gap-1 text-13 text-brand underline-offset-4 hover:underline">
                        Open the meeting
                        <ArrowRight className="size-3.5" strokeWidth={1.5} />
                      </Link>
                    ))}
                  </div>
                </li>
              ))}
              {send.isPending && (
                <li className="flex gap-2.5">
                  <UserAvatar user={me} size={20} pa className="mt-0.5" />
                  <span className="text-13 text-muted-foreground">Thinking…</span>
                </li>
              )}
              <div ref={end} />
            </ol>
          )}
        </div>

        {send.isError && <p className="type-small border-t px-4 py-2 text-destructive">Your PA could not answer. Try again in a moment.</p>}
        <form
          className="flex items-end gap-2 border-t p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Textarea
            autoFocus
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="When am I free tomorrow?"
            aria-label="Message your PA"
            className="max-h-40 min-h-8 resize-none py-1.5"
          />
          <Button size="icon" aria-label="Send" disabled={!text.trim() || send.isPending}>
            <ArrowUp strokeWidth={1.5} />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}
