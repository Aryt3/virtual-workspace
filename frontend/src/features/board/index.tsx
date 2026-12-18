import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FolderPlus, SquareKanban } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import { EmptyState } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentProject } from "@/session";
import { Board, BoardSkeleton } from "./Board";

/** The project's kanban: five fixed columns, drag between them, offer tasks to people, plan from a brief. */
export function BoardPage() {
  const { project, missing, loading } = useCurrentProject();
  if (loading) return <BoardSkeleton />;
  if (missing) return <EmptyState icon={SquareKanban} title="Could not load the board" description="Check your connection and try again." />;
  if (!project) return <NoProject />;
  return <Board key={project.id} projectId={project.id} />;
}

function NoProject() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const create = useMutation({
    mutationFn: () => api.createProject({ name: name.trim(), client: client.trim() }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
  return (
    <EmptyState
      icon={FolderPlus}
      title="Start your first client project"
      description="A project has a board, a team and the agents working on it."
      action={
        <form
          className="mt-1 flex w-full max-w-md flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <div className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name" aria-label="Project name" autoFocus />
            <Input value={client} onChange={(e) => setClient(e.target.value)} placeholder="Client" aria-label="Client" />
            <Button disabled={!name.trim() || create.isPending}>Create project</Button>
          </div>
          {create.isError && <p className="type-small text-destructive">{(create.error as Error).message}</p>}
        </form>
      }
    />
  );
}
