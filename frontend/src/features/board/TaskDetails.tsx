import { useMutation } from "@tanstack/react-query";
import { PencilLine } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { api } from "@/api/client";
import { useApplyTask, useUsers } from "@/api/hooks";
import type { Task, TaskPatch } from "@/api/types";
import { FormField, TagInput, UserAvatar } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useMe } from "@/session";

/** Entry point for the signed-in task header. */
export function EditTaskButton({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  return (
    <TaskDetails task={task} open={open} onOpenChange={setOpen}>
      <Button
        variant="ghost"
        className="text-foreground-secondary max-lg:size-8 max-lg:px-0!"
        aria-label="Edit task details"
        title="Edit task details"
      >
        <PencilLine strokeWidth={1.5} />
        <span className="max-lg:sr-only">Edit task</span>
      </Button>
    </TaskDetails>
  );
}

export function TaskDetails({ task, open, onOpenChange, restoreFocus, children }: {
  task: Task;
  open: boolean;
  onOpenChange(open: boolean): void;
  restoreFocus?(): void;
  children?: ReactNode;
}) {
  const applyTask = useApplyTask();
  const save = useMutation({
    mutationFn: (patch: TaskPatch) => api.patchTask(task.id, patch),
    onSuccess: (updated) => {
      applyTask(updated);
      onOpenChange(false);
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (save.isPending) return;
        save.reset();
        onOpenChange(next);
      }}
    >
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!save.isPending}
        onCloseAutoFocus={(e) => {
          if (!restoreFocus) return;
          e.preventDefault();
          restoreFocus();
        }}
      >
        <DetailsForm
          task={task}
          onCancel={() => onOpenChange(false)}
          onSave={save.mutate}
          saving={save.isPending}
          failed={save.isError}
        />
      </DialogContent>
    </Dialog>
  );
}

function DetailsForm({ task, onCancel, onSave, saving, failed }: {
  task: Task;
  onCancel(): void;
  onSave(patch: TaskPatch): void;
  saving: boolean;
  failed: boolean;
}) {
  const id = useId();
  const me = useMe();
  const users = useUsers();
  // Untouched fields follow live changes; never send back a stale status, position or owner.
  const [patch, setPatch] = useState<TaskPatch>({});
  const draft = { ...task, ...patch };
  const title = draft.title.trim();
  const valid = title.length > 0 && Object.keys(patch).length > 0 && !saving;
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(patch.title === undefined ? patch : { ...patch, title });
      }}
    >
      <DialogHeader className="text-left">
        <DialogTitle>Task details</DialogTitle>
        <DialogDescription>Give your team and agents a clear goal before work starts.</DialogDescription>
      </DialogHeader>
      <fieldset disabled={saving} className="grid min-w-0 gap-4">
        <FormField label="Title" htmlFor={`${id}-title`}>
          <Textarea
            id={`${id}-title`}
            value={draft.title}
            className="max-h-24 min-h-9 resize-none"
            onChange={(e) => setPatch({ ...patch, title: e.target.value })}
          />
        </FormField>
        <FormField label="Description" htmlFor={`${id}-description`}>
          <Textarea
            id={`${id}-description`}
            autoFocus={!task.description}
            value={draft.description}
            placeholder="What should change? How will you know it’s done?"
            className="max-h-48 min-h-28"
            onChange={(e) => setPatch({ ...patch, description: e.target.value })}
          />
        </FormField>
        <FormField label="Required expertise" htmlFor={`${id}-expertise`} hint="Press Enter or comma after each skill. Offers use these skills to rank people.">
          <div className="min-w-0 [&_[data-slot=tag-input]>span]:h-auto [&_[data-slot=tag-input]>span]:min-h-5 [&_[data-slot=tag-input]>span]:max-w-full [&_[data-slot=tag-input]>span]:wrap-anywhere">
            <TagInput id={`${id}-expertise`} value={draft.required_expertise} onChange={(required_expertise) => setPatch({ ...patch, required_expertise })} />
          </div>
        </FormField>
        <FormField label="Assignee" htmlFor={`${id}-assignee`}>
          <Select
            disabled={!users.data || saving}
            value={draft.assignee_id ?? "unassigned"}
            onValueChange={(id) => setPatch({ ...patch, assignee_id: id === "unassigned" ? null : id })}
          >
            <SelectTrigger id={`${id}-assignee`} className="w-full min-w-0">
              <SelectValue placeholder={users.isError ? "Could not load the team" : "Loading team…"} />
            </SelectTrigger>
            <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
              <SelectItem value="unassigned"><UserAvatar user={null} size={20} />Unassigned</SelectItem>
              {users.data?.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  <UserAvatar user={user} size={20} />
                  <span className="truncate">{user.name}{user.id === me.id && " (you)"}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      </fieldset>
      {failed && <p className="type-small text-destructive" role="alert">Could not save the changes. Try again.</p>}
      <DialogFooter className="flex-row justify-end">
        <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>Cancel</Button>
        <Button disabled={!valid}>{saving ? "Saving…" : "Save changes"}</Button>
      </DialogFooter>
    </form>
  );
}
