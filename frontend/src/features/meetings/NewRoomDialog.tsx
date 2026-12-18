import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { keys, useUsers } from "@/api/hooks";
import type { Channel, ID } from "@/api/types";
import { FormField as Field, PeoplePicker } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCurrentProject, useMe } from "@/session";

/** A free-standing room: people, their PAs and the manager settle one question in the open. */
export function NewRoomDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { project } = useCurrentProject();
  const users = useUsers().data ?? [];
  const titleId = useId();
  const topicId = useId();
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("");
  const [ids, setIds] = useState<ID[]>([me.id]);
  useEffect(() => {
    if (!open) return;
    setTitle("");
    setTopic("");
    setIds([me.id]);
  }, [open, me.id]);

  const create = useMutation({
    mutationFn: () => api.createChannel({ title: title.trim(), topic: topic.trim(), participant_ids: ids, project_id: project?.id }),
    onSuccess: (c) => {
      qc.setQueryData<Channel>(keys.channel(c.id), (old) => ((old?.messages?.length ?? 0) > (c.messages?.length ?? 0) ? old : c));
      qc.setQueryData<Channel[]>(keys.channels(me.id), (l) => (l && !l.some((x) => x.id === c.id) && c.participant_ids.includes(me.id) ? [c, ...l] : l));
      onOpenChange(false);
      nav(`/meetings?room=${c.id}`);
    },
  });
  const ready = title.trim().length > 0 && ids.length >= 2;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New room</DialogTitle>
          <DialogDescription>
            Only members can post. Anyone signed in to the workspace can read messages, including free times and preferences shared by PAs.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !create.isPending) create.mutate();
          }}
        >
          <Field label="Name" htmlFor={titleId}>
            <Input id={titleId} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Kickoff timing" />
          </Field>
          <Field label="What should it settle?" htmlFor={topicId}>
            <Textarea id={topicId} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Agree when to hold the kickoff with the client" className="min-h-16 resize-none" />
          </Field>
          <Field label="People" hint={ids.length < 2 ? "Pick at least two people." : "Each person’s PA joins with them."}>
            <PeoplePicker users={users} value={ids} onChange={setIds} meId={me.id} aria-label="People" />
          </Field>
          {create.isError && (
            <p role="alert" className="type-small text-destructive">
              {(create.error as Error).message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || create.isPending}>
              {create.isPending ? "Opening…" : "Open room"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
