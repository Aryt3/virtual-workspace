import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, isMissing } from "../api/client";
import { keys, useUserMap } from "../api/hooks";
import type { Decision, Run, Task } from "../api/types";
import { useLive } from "../live/useLive";
import { useMe, useSession } from "../session";
import { Avatar, firstName, Status, timeAgo } from "./ui";

const ACTIVE_RUN = (r: Run) => !["done", "failed", "stopped"].includes(r.status);

export function Sidebar() {
  const me = useMe();
  const { signOut } = useSession();
  const nav = useNavigate();
  const qc = useQueryClient();

  const inbox = useQuery({ queryKey: keys.inbox(me.id), queryFn: () => api.decisions(me.id, "pending") });
  const runs = useQuery({ queryKey: keys.runs(me.id), queryFn: () => api.runs(me.id, true) });
  const myTasks = useQuery({ queryKey: keys.userTasks(me.id), queryFn: () => api.userTasks(me.id) });

  useLive([`user:${me.id}`], (e) => {
    if (e.type === "decision.requested" && e.data.user_id === me.id && e.data.status === "pending") {
      qc.setQueryData<Decision[]>(keys.inbox(me.id), (l = []) => [e.data, ...l.filter((d) => d.id !== e.data.id)]);
    }
    if (e.type === "decision.answered" && e.data.user_id === me.id) {
      qc.setQueryData<Decision[]>(keys.inbox(me.id), (l = []) => l.filter((d) => d.id !== e.data.id));
    }
    if (e.type === "run.updated" && e.data.user_id === me.id) {
      qc.setQueryData<Run[]>(keys.runs(me.id), (l = []) => {
        const rest = l.filter((r) => r.id !== e.data.id);
        return ACTIVE_RUN(e.data) ? [e.data, ...rest] : rest;
      });
    }
    if (e.type === "task.created" || e.type === "task.updated" || e.type === "task.deleted") {
      const mine = e.type !== "task.deleted" && (e.data.assignee_id === me.id || e.data.offered_to_id === me.id);
      qc.setQueryData<Task[]>(keys.userTasks(me.id), (l) => {
        if (!l) return l;
        const rest = l.filter((t) => t.id !== e.data.id);
        return mine ? [...rest, e.data] : rest;
      });
    }
  });

  const pending = inbox.data ?? [];
  const activeRuns = (runs.data ?? []).filter(ACTIVE_RUN);
  const taskTitle = (id: string) =>
    myTasks.data?.find((t) => t.id === id)?.title ?? qc.getQueryData<Task>(keys.task(id))?.title ?? "Task";
  const runTaskIds = new Set(activeRuns.map((r) => r.task_id));
  const assigned = (myTasks.data ?? []).filter((t) => t.assignee_id === me.id && t.status !== "done" && !runTaskIds.has(t.id));

  return (
    <aside className="sidebar">
      <div className="brand">
        <BrandMark />
        <span>Workbench</span>
      </div>

      <button className="me" onClick={() => { signOut(); nav("/who"); }} title="Switch user">
        <Avatar user={me} size={30} />
        <span className="me-text">
          <span className="me-name">{me.name}</span>
          <span className="me-sub">Switch user</span>
        </span>
      </button>

      <section className="side-section inbox" aria-labelledby="inbox-h">
        <h2 id="inbox-h">
          Waiting on you <span className={`count${pending.length ? " count-hot" : ""}`}>{pending.length}</span>
        </h2>
        {inbox.isError ? (
          <p className="side-empty">Inbox unavailable.</p>
        ) : pending.length === 0 ? (
          <p className="side-empty">{inbox.isLoading ? "Loading…" : "Nothing needs you. Agents will ask here."}</p>
        ) : (
          <ul className="decisions">
            {pending.map((d) => (
              <DecisionItem key={d.id} decision={d} />
            ))}
          </ul>
        )}
      </section>

      <section className="side-section" aria-labelledby="runs-h">
        <h2 id="runs-h">My active work</h2>
        <ul className="side-list">
          {activeRuns.map((r) => (
            <li key={r.id}>
              <Link to={`/tasks/${r.task_id}`} className="side-link">
                <span className="side-link-title">{taskTitle(r.task_id)}</span>
                <Status status={r.status} />
              </Link>
            </li>
          ))}
          {assigned.map((t) => (
            <li key={t.id}>
              <Link to={`/tasks/${t.id}`} className="side-link">
                <span className="side-link-title">{t.title}</span>
                <span className="side-link-meta">{t.status.replace("_", " ")}</span>
              </Link>
            </li>
          ))}
        </ul>
        {activeRuns.length === 0 && assigned.length === 0 && (
          <p className="side-empty">
            {runs.isError && myTasks.isError && isMissing(runs.error)
              ? "Runs and tasks appear here once the board and execution modules are running."
              : "No tasks assigned to you."}
          </p>
        )}
      </section>
    </aside>
  );
}

const KIND_LABEL: Record<string, string> = {
  task_offer: "Task offer",
  meeting_confirm: "Meeting",
  agent_blocked: "Agent needs input",
};

const OPTION_LABEL: Record<string, string> = {
  accept: "Accept",
  delegate: "Delegate",
  confirm: "Confirm",
  decline: "Decline",
};

function DecisionItem({ decision: d }: { decision: Decision }) {
  const me = useMe();
  const qc = useQueryClient();
  const users = useUserMap();
  const [text, setText] = useState("");
  const [delegating, setDelegating] = useState(false);

  const answer = useMutation({
    mutationFn: (a: string) => api.answerDecision(d.id, a),
    onMutate: () => {
      const prev = qc.getQueryData<Decision[]>(keys.inbox(me.id));
      qc.setQueryData<Decision[]>(keys.inbox(me.id), (l = []) => l.filter((x) => x.id !== d.id));
      return prev;
    },
    onError: (_e, _a, prev) => qc.setQueryData(keys.inbox(me.id), prev),
  });

  const taskId = d.context.task_id as string | undefined;
  const others = [...users.values()].filter((u) => u.id !== me.id);

  return (
    <li className={`decision kind-${d.kind}`}>
      <div className="decision-head">
        <span className="decision-kind">{KIND_LABEL[d.kind] ?? d.kind.replace(/_/g, " ")}</span>
        <time dateTime={d.created_at}>{timeAgo(d.created_at)}</time>
      </div>
      <p className="decision-q">{d.question}</p>
      {taskId && (
        <Link className="decision-ctx" to={`/tasks/${taskId}`}>
          Open task
        </Link>
      )}
      {d.options.length > 0 ? (
        delegating ? (
          <div className="decision-delegate">
            <span>Delegate to</span>
            <div className="option-row">
              <button className="btn btn-sm" onClick={() => answer.mutate("delegate")}>
                Best match
              </button>
              {others.map((u) => (
                <button key={u.id} className="btn btn-sm" onClick={() => answer.mutate(`delegate:${u.id}`)}>
                  {firstName(u)}
                </button>
              ))}
              <button className="btn btn-sm btn-ghost" onClick={() => setDelegating(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="option-row">
            {d.options.map((o, i) => (
              <button
                key={o}
                className={`btn btn-sm ${i === 0 ? "btn-primary" : ""}`}
                disabled={answer.isPending}
                onClick={() => (o === "delegate" && others.length ? setDelegating(true) : answer.mutate(o))}
              >
                {OPTION_LABEL[o] ?? o}
              </button>
            ))}
          </div>
        )
      ) : (
        <form
          className="decision-free"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) answer.mutate(text.trim());
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type your answer" aria-label="Answer" />
          <button className="btn btn-sm btn-primary" disabled={!text.trim() || answer.isPending}>
            Send
          </button>
        </form>
      )}
      {answer.isError && <p className="error">{(answer.error as Error).message}</p>}
    </li>
  );
}

function BrandMark() {
  // A small root with three branches: one team, many agents.
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <rect x="8" y="1.5" width="6" height="5" rx="1.2" fill="currentColor" />
      <path d="M11 6.5v4M4 10.5h14M4 10.5v4M11 10.5v4M18 10.5v4" stroke="currentColor" strokeWidth="1.5" fill="none" />
      <rect x="1.5" y="14.5" width="5" height="5" rx="2.5" fill="var(--human)" />
      <rect x="8.5" y="14.5" width="5" height="5" rx="1" fill="currentColor" />
      <rect x="15.5" y="14.5" width="5" height="5" rx="1" fill="currentColor" />
    </svg>
  );
}
