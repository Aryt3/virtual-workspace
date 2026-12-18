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
  const create = useMutation({
    mutationFn: (t: string) => api.createTask(projectId, { title: t, status }),
    onSuccess: (t) => {
      applyTask(t);
      setTitle("");
    },
    onError: () => toast.error("Could not add the task."),
  });
  const submit = () => {
    const t = title.trim();
    if (t && !create.isPending) create.mutate(t);
  };

  // In a long column the end is below the fold.
  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);

  // Clicking anywhere else closes an empty composer.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!form.current?.contains(e.target as Node) && !title.trim()) onDone();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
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
        autoFocus
        rows={2}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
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
          Add task
        </Button>
      </div>
    </form>
  );
}
