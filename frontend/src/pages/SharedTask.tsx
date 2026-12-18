import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import { keys, useUserMap } from "../api/hooks";
import type { SharedView } from "../api/types";
import { QueryState } from "../components/ui";
import { useLiveStatus } from "../live/useLive";
import { ExecutionBody, TaskHeader, useTaskLive } from "./TaskView";

/** Read-only, no login: what a client sees from a shared link. */
export function SharedTaskPage() {
  const { token = "" } = useParams();
  const shared = useQuery({ queryKey: ["shared", token], queryFn: () => api.shared(token), retry: false });
  return (
    <div className="shared">
      <header className="shared-bar">
        <span className="brand-word">Workbench</span>
        <span className="shared-note">Read-only view shared by the team</span>
        <LivePill />
      </header>
      <main className="content">
        {shared.data ? (
          <SharedBody token={token} view={shared.data} />
        ) : (
          <QueryState error={shared.error} loading={shared.isLoading} module="execution" what="shared tasks" />
        )}
      </main>
    </div>
  );
}

function SharedBody({ token, view }: { token: string; view: SharedView }) {
  const users = useUserMap();
  const { run, tree, log } = useTaskLive(view.task.id, { run: view.run, nodes: view.nodes });
  // Live `task.updated` events land in the task cache (useTaskLive), so read the task from there.
  const task =
    useQuery({
      queryKey: keys.task(view.task.id),
      queryFn: () => api.shared(token).then((v) => v.task),
      initialData: view.task,
    }).data ?? view.task;
  return (
    <div className="task-page">
      <TaskHeader task={task} users={users} readOnly />
      <ExecutionBody
        task={task}
        run={run.data ?? null}
        nodes={tree.data?.nodes ?? []}
        treeError={null}
        treeLoading={false}
        log={log.data ?? []}
        readOnly
      />
    </div>
  );
}

function LivePill() {
  const live = useLiveStatus();
  return (
    <span className={`live live-${live}`}>
      <span className="live-dot" aria-hidden />
      {live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Offline"}
    </span>
  );
}
