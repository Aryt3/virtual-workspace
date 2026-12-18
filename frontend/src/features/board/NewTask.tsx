import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { useApplyTask } from "@/api/hooks";
import type { ID, TaskStatus } from "@/api/types";
import { Button } from "@/components/ui/button";

/** The inline composer a column's "+" opens. Enter adds and stays open for the next one; Escape closes. */
export function NewTask({ projectId, status, onDone }: { projectId: ID; status: TaskStatus; onDone(): void }) {
  const [title, setTitle] = useState("");
  const applyTask = useApplyTask();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const create = useMutation({
    mutationFn: (t: string) => api.createTask(projectId, { title: t, status }),
    onSuccess: (t) => applyTask(t),
    onError: (_error, submitted) => {
      setTitle((next) => next || submitted);
      toast.error("Could not add the task.", { description: submitted });
    },
  });
  const submit = () => {
    const t = title.trim();
    if (!t || create.isPending) return;
    input.current?.focus();
    setTitle(""); // Clear on submission, not on acknowledgement: the next title may be under way.
    create.mutate(t);
  };

  // Wait for the new card to render above us, especially in a short window.
  useEffect(() => {
    if (form.current?.contains(document.activeElement)) {
      form.current.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [create.data]);

  // Closing on pointerdown can scroll the tapped card out from under the pointer before click.
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!form.current?.contains(e.target as Node) && !title.trim()) onDone();
    };
    document.addEventListener("click", away, true);
    return () => document.removeEventListener("click", away, true);
  }, [title, onDone]);

  return (
    <form
      ref={form}
      className="flex shrink-0 flex-col gap-2 rounded-lg border border-border-strong bg-card p-3 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={input}
        autoFocus
        rows={2}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") onDone();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder="Task title"
        aria-label="New task title"
        className="type-title w-full resize-none bg-transparent outline-none placeholder:font-normal"
      />
      <div className="flex items-center justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" disabled={!title.trim() || create.isPending}>
          {create.isPending ? "Adding…" : "Add task"}
        </Button>
      </div>
    </form>
  );
}
