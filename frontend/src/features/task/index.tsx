import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError, isMissing } from "@/api/client";
import { keys, useApplyTask, useTask, useUserMap } from "@/api/hooks";
import type { AgentNode, ID, Run, RunLogEntry, Task, User } from "@/api/types";
import { AgentTree } from "./AgentTree";
import { Avatar, clock, Empty, QueryState, scrollToEnd, SourceBadge, Status } from "@/legacy/ui";
import { applyNode } from "@/live/applyNode";
import { useLive } from "@/live/useLive";
import { PageActions, useBreadcrumb } from "@/components/app";
import { Button } from "@/components/ui/button";
import { LegacyPage } from "@/legacy/LegacyPage";
import { mockEnabled } from "@/mock";

const ACTIVE = (r: Run | null | undefined) => !!r && !["done", "failed", "stopped"].includes(r.status);

export function TaskPage() {
  const { taskId = "" } = useParams();
  const task = useTask(taskId);
  useBreadcrumb([{ label: "Board", to: "/board" }, { label: task.data?.title ?? "Task" }]);
  // Ported from the old UI as is; phase two rebuilds this screen on the design system.
  return (
    <LegacyPage>
      {task.isLoading ? (
        <QueryState error={null} loading what="tasks" />
      ) : task.isError && task.error instanceof ApiError && task.error.status === 404 ? (
        <Empty title="Task not found">
          It may have been deleted. <Link to="/board">Back to the board</Link>
        </Empty>
      ) : task.isError || !task.data ? (
        <QueryState error={task.error ?? new Error("Task not found")} what="tasks" />
      ) : (
        <TaskExecution task={task.data} />
      )}
    </LegacyPage>
  );
}

/** Live state for one task: its run, log and agent tree. Shared by the signed-in and the read-only view. */
export function useTaskLive(
  taskId: ID,
  initial?: { run: Run | null; nodes: AgentNode[] },
  /** The share link reads everything through /api/shared/{token}: it passes its own loaders here. */
  shared?: { view: () => Promise<{ run: Run | null; nodes: AgentNode[] }>; log: () => Promise<RunLogEntry[]> },
) {
  const qc = useQueryClient();
  const applyTask = useApplyTask();
  const run = useQuery({
    queryKey: keys.taskRun(taskId),
    queryFn: async () => {
      if (shared) return (await shared.view()).run;
      try {
        return await api.taskRun(taskId);
      } catch (e) {
        if (isMissing(e)) return null; // no run yet (or no execution module)
        throw e;
      }
    },
    initialData: initial ? initial.run : undefined,
  });
  const tree = useQuery({
    queryKey: keys.tree(taskId),
    queryFn: async () => (shared ? { nodes: (await shared.view()).nodes } : api.tree(taskId)),
    initialData: initial ? { nodes: initial.nodes } : undefined,
    retry: false,
  });
  const runId = run.data?.id;
  const log = useQuery({
    queryKey: keys.log(runId ?? ""),
    queryFn: () => (shared ? shared.log() : api.runLog(runId!)),
    enabled: !!runId,
    retry: false,
  });

  useLive([`task:${taskId}`], (e) => {
    if (e.type === "run.updated" && e.data.task_id === taskId) qc.setQueryData(keys.taskRun(taskId), e.data);
    if (e.type === "agent_node.upserted" && e.data.task_id === taskId) applyNode(qc, e.data);
    if (e.type === "task.updated" && e.data.id === taskId) applyTask(e.data);
    if (e.type === "run.log") {
      const rid = e.data.run_id ?? runId;
      if (!rid || rid !== runId) return;
      qc.setQueryData<RunLogEntry[]>(keys.log(rid), (l = []) =>
        l.some((x) => x.seq === e.data.seq) ? l : [...l, e.data].sort((a, b) => a.seq - b.seq),
      );
    }
  });

  return { run, tree, log };
}

function TaskExecution({ task }: { task: Task }) {
  const qc = useQueryClient();
  const users = useUserMap();
  const { run, tree, log } = useTaskLive(task.id);
  const r = run.data ?? null;
  const [shareToken, setShareToken] = useState<string | null>(null);

  const setRun = (next: Run) => qc.setQueryData(keys.taskRun(task.id), next);
  const deploy = useMutation({
    mutationFn: () => api.deploy(task.id),
    onSuccess: (next) => {
      setRun(next);
      qc.invalidateQueries({ queryKey: keys.tree(task.id) });
    },
  });
  const action = useMutation({
    mutationFn: (a: "pause" | "resume" | "stop") => api.runAction(r!.id, a),
    onSuccess: setRun,
  });
  const share = useMutation({
    mutationFn: () => api.share(task.id),
    onSuccess: (s) => setShareToken(s.token),
  });

  const executionMissing = run.isError && isMissing(run.error);

  return (
    <div className="task-page">
      <PageActions>
        <Button variant="outline" onClick={() => share.mutate()} disabled={share.isPending}>
          Share
        </Button>
        {!ACTIVE(r) && (
          <Button onClick={() => deploy.mutate()} disabled={deploy.isPending}>
            {deploy.isPending ? "Deploying…" : r ? "Deploy again" : "Deploy agents"}
          </Button>
        )}
      </PageActions>
      <TaskHeader task={task} users={users}>
        <div className="page-actions">
          {r && ACTIVE(r) && (
            <>
              {r.status === "paused" ? (
                <button className="btn" onClick={() => action.mutate("resume")} disabled={action.isPending}>
                  Resume
                </button>
              ) : (
                <button className="btn" onClick={() => action.mutate("pause")} disabled={action.isPending}>
                  Pause
                </button>
              )}
              <button className="btn btn-danger" onClick={() => action.mutate("stop")} disabled={action.isPending}>
                Stop
              </button>
            </>
          )}
          {r && r.status === "done" && r.preview_url && (
            // A finished run keeps its container so the preview stays up; stopping removes it.
            <button className="btn" onClick={() => action.mutate("stop")} disabled={action.isPending}>
              Shut down preview
            </button>
          )}
        </div>
      </TaskHeader>
      {(deploy.isError || action.isError || share.isError) && (
        <p className="error banner">{((deploy.error ?? action.error ?? share.error) as Error).message}</p>
      )}
      {shareToken && <ShareBox token={shareToken} onClose={() => setShareToken(null)} />}

      <ExecutionBody
        task={task}
        run={r}
        nodes={tree.data?.nodes ?? []}
        treeError={tree.error}
        treeLoading={tree.isLoading}
        log={log.data ?? []}
        executionMissing={executionMissing}
      />
    </div>
  );
}

export function TaskHeader({ task, users, children }: { task: Task; users: Map<ID, Pick<User, "id" | "name">>; children?: React.ReactNode; readOnly?: boolean }) {
  const assignee = task.assignee_id ? users.get(task.assignee_id) : null;
  return (
    <div className="page-head task-head">
      <div className="task-head-text">
        <h1>{task.title}</h1>
        <div className="task-meta">
          <span className={`col-pill col-${task.status}`}>{task.status.replace("_", " ")}</span>
          {assignee && (
            <span className="assignee">
              <Avatar user={assignee} size={20} />
              {assignee.name}
            </span>
          )}
          {task.required_expertise.map((x) => (
            <span key={x} className="tag">
              {x}
            </span>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
}

export function ExecutionBody(props: {
  task: Task;
  run: Run | null;
  nodes: AgentNode[];
  treeError: unknown;
  treeLoading: boolean;
  log: RunLogEntry[];
  executionMissing?: boolean;
  readOnly?: boolean;
}) {
  const { run, log, readOnly } = props;
  // A task keeps the agents of every earlier run; show this run's Docker agents plus agents from other sources.
  const nodes = props.nodes.filter(
    (n) => n.source !== "docker" || !run || ((n.meta?.run_id as string | undefined) ?? run.id) === run.id,
  );
  const [selected, setSelected] = useState<ID | null>(null);
  const selectedNode = nodes.find((n) => n.id === selected) ?? null;

  return (
    <div className="exec">
      <section className="exec-tree" aria-label="Agent tree">
        {props.treeLoading ? (
          <div className="loading">Loading agents…</div>
        ) : nodes.length > 0 ? (
          <AgentTree nodes={nodes} selectedId={selected} onSelect={setSelected} />
        ) : props.treeError && isMissing(props.treeError) ? (
          <QueryState error={props.treeError} what="agent trees" />
        ) : (
          <Empty title="No agents yet">
            {readOnly ? "Agents will appear here as soon as the run starts." : "Deploy agents and the lead agent will appear here with every sub-agent it starts, from any product."}
          </Empty>
        )}
      </section>
      <aside className="exec-rail">
        <div className="exec-col">
          <RunPanel run={run} readOnly={readOnly} missing={props.executionMissing} />
          {!readOnly && run && (["running", "waiting", "paused", "starting"].includes(run.status) || (run.status === "done" && run.preview_url)) && (
            // A done run whose container is still up can be picked up again with a message.
            <MessageLead runId={run.id} />
          )}
        </div>
        {run?.preview_url && <Preview url={run.preview_url} />}
        <LogPanel log={log} nodes={nodes} selected={selectedNode} onClear={() => setSelected(null)} />
      </aside>
    </div>
  );
}

function RunPanel({ run, readOnly, missing }: { run: Run | null; readOnly?: boolean; missing?: boolean }) {
  return (
    <div className="panel run-panel">
      <h2>Run</h2>
      {run ? (
        <>
          <div className="run-line">
            <Status status={run.status} />
            <span className="muted">started {clock(run.created_at)}</span>
          </div>
          {run.status === "failed" && run.error && <p className="error">{run.error}</p>}
        </>
      ) : (
        <p className="muted">
          {missing ? "Agents cannot be deployed right now." : readOnly ? "Not started." : "Not deployed yet."}
        </p>
      )}
    </div>
  );
}

function Preview({ url }: { url: string }) {
  const [open, setOpen] = useState(true);
  const external = !url.startsWith("data:");
  return (
    <div className="panel preview">
      <div className="panel-head">
        <h2>Preview</h2>
        {external && (
          <a href={url} target="_blank" rel="noreferrer" className="link">
            Open in new tab
          </a>
        )}
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide" : "Show"}
        </button>
      </div>
      {open && <iframe src={url} title="Preview of the running app" sandbox="allow-scripts allow-forms allow-same-origin" />}
    </div>
  );
}

function MessageLead({ runId }: { runId: ID }) {
  const [text, setText] = useState("");
  const send = useMutation({ mutationFn: () => api.runMessage(runId, text.trim()), onSuccess: () => setText("") });
  return (
    <form
      className="panel message-lead"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) send.mutate();
      }}
    >
      <h2>
        <label htmlFor="lead-msg">Tell the lead agent</label>
      </h2>
      <div className="composer">
        <input id="lead-msg" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Use navy for the Pay button and move on" />
        <button className="btn btn-primary" disabled={!text.trim() || send.isPending}>
          Send
        </button>
      </div>
      {send.isError && <p className="error">{(send.error as Error).message}</p>}
    </form>
  );
}

function LogPanel({ log, nodes, selected, onClear }: { log: RunLogEntry[]; nodes: AgentNode[]; selected: AgentNode | null; onClear: () => void }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const shown = selected ? log.filter((l) => l.node_id === selected.id) : log;
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) scrollToEnd(end.current);
  }, [shown.length]);
  return (
    <div className="panel log">
      <div className="panel-head">
        <h2>Log</h2>
        {selected && (
          <span className="log-filter">
            {selected.name}
            <button className="btn btn-sm btn-ghost" onClick={onClear}>
              Show all
            </button>
          </span>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="muted">{selected ? "Nothing from this agent yet." : "The log fills in as agents work."}</p>
      ) : (
        <ol className="log-list" ref={box}>
          {shown.map((l) => {
            const n = l.node_id ? byId.get(l.node_id) : undefined;
            return (
              <li key={l.seq} className={`log-${l.kind}`}>
                <time>{clock(l.at)}</time>
                <span className="log-who">
                  {n ? n.name : l.kind === "user" ? "You" : "Run"}
                  {n && <SourceBadge source={n.source} />}
                </span>
                <span className="log-text">{l.text}</span>
              </li>
            );
          })}
          <div ref={end} />
        </ol>
      )}
    </div>
  );
}

function ShareBox({ token, onClose }: { token: string; onClose: () => void }) {
  const url = `${window.location.origin}/shared/${token}${mockEnabled() ? "?mock=1" : ""}`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="share-box" role="status">
      <span>Anyone with this link can watch this task live, read-only, without signing in.</span>
      <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Share link" />
      <button
        className="btn btn-sm btn-primary"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => setCopied(true));
        }}
      >
        {copied ? "Copied" : "Copy link"}
      </button>
      <a className="btn btn-sm" href={url} target="_blank" rel="noreferrer">
        Open
      </a>
      <button className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close">
        Close
      </button>
    </div>
  );
}
