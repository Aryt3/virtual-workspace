import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, ChevronRight, ExternalLink, MonitorPlay, RotateCw } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { firstName } from "@/api/hooks";
import type { AgentNode, Decision, ID, Run, RunLogEntry, Task } from "@/api/types";
import {
  Digits,
  DecisionActions,
  EmptyState,
  formatDateTime,
  formatDuration,
  nodeStatus,
  SourceIcon,
  sourceLabel,
  StatusBadge,
  StatusDot,
  UserLabel,
} from "@/components/app";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Fold, RunLog } from "./RunLog";
import { describeStep } from "./steps";
import { ancestry, nowLine, type TreeModel } from "./tree";

type Person = { id: ID; name: string };

export interface InspectorProps {
  task: Task;
  run: Run | null;
  tree: TreeModel;
  log: RunLogEntry[];
  people: Map<ID, Person>;
  selected: AgentNode | null;
  /** Select an agent (and bring it into view on the canvas), or null for the overview. */
  onSelect(id: ID | null): void;
  /** My pending decisions; the ones an agent of this run is waiting on can be answered here. */
  decisions: Decision[];
  /** A share link: no composer, no answers. */
  readOnly?: boolean;
  /** The signed-in user, to tell "waiting on you" from "waiting on Mara". */
  viewerId?: ID;
}

/** Can the lead still take a message? An active run, or a finished one whose container is still up. */
export function canMessage(run: Run | null): run is Run {
  if (!run || run.demo) return false;
  if (["starting", "running", "waiting", "paused"].includes(run.status)) return true;
  return run.status === "done" && hasContainer(run);
}

/** A finished run keeps its container (and its preview) until it is shut down. */
export function hasContainer(run: Run): boolean {
  return run.preview_live ?? !!run.preview_url;
}

export function Inspector(props: InspectorProps) {
  const { run, selected, readOnly } = props;
  return (
    <aside className="flex h-full min-h-0 flex-col bg-background" aria-label="Inspector">
      <div className="flex min-h-0 flex-1 flex-col">{selected ? <AgentDetail {...props} agent={selected} /> : <Overview {...props} />}</div>
      {!readOnly && canMessage(run) && <MessageLead run={run} />}
      {!readOnly && run?.demo && ["running", "waiting"].includes(run.status) && (
        <p className="type-small shrink-0 border-t px-4 py-3 text-muted-foreground">Sample run from the demo data: nothing is running behind it. Stop it and deploy to start real agents.</p>
      )}
    </aside>
  );
}

// ---- nothing selected: the run ------------------------------------------------------------------------

type Tab = "activity" | "preview" | "details";

function Overview({ task, run, tree, log, people, decisions, onSelect, readOnly }: InspectorProps) {
  const [tab, setTab] = useState<Tab>("activity");
  // Show the preview the moment the lead opens one, unless the user has picked a tab themselves.
  const picked = useRef(false);
  const watched = useRef<ID | null>(null); // a run we have seen without a preview
  useEffect(() => {
    if (!run) return;
    if (!run.preview_url) watched.current = run.id;
    else if (watched.current === run.id && !picked.current) setTab("preview");
  }, [run]);

  const asking = decisions.filter((d) => d.context.node_id && tree.byId.has(d.context.node_id));

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        picked.current = true;
        setTab(v as Tab);
      }}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="flex h-10 shrink-0 items-center border-b px-3">
        <TabsList variant="line" className="h-10 gap-3 p-0">
          <TabsTrigger value="activity" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Activity
          </TabsTrigger>
          <TabsTrigger value="preview" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Preview
            {run?.preview_url && <span className="size-1.5 rounded-full bg-status-done" role="img" aria-label="Live" />}
          </TabsTrigger>
          <TabsTrigger value="details" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Details
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="activity" className="flex min-h-0 flex-col">
        {asking.map((d) => {
          const agent = tree.byId.get(d.context.node_id!)!;
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => onSelect(agent.id)}
              className="flex shrink-0 items-center gap-2 border-b border-status-attention-border bg-status-attention-subtle px-4 py-2 text-left outline-none hover:bg-status-attention-border/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              <StatusDot status="waiting" />
              <span className="min-w-0 flex-1 truncate text-13 text-status-attention-text">
                <span className="font-medium">{agent.name} needs you:</span> {d.question}
              </span>
              <span className="type-meta shrink-0 text-status-attention-text">Answer</span>
              <ChevronRight className="size-3.5 shrink-0 text-status-attention" strokeWidth={2} aria-hidden />
            </button>
          );
        })}
        {run?.status === "failed" && run.error && (
          <p className="type-small shrink-0 border-b border-status-failed-border bg-status-failed-subtle px-4 py-2 text-status-failed">{run.error}</p>
        )}
        <RunLog
          entries={log}
          agents={tree.byId}
          onSelectAgent={onSelect}
          userLabel={readOnly ? "Team" : "You"}
          empty={run ? "The log fills in as agents work." : readOnly ? "Nothing has run yet." : "Deploy agents and their work shows up here, line by line."}
          className="flex-1"
        />
      </TabsContent>

      <TabsContent value="preview" className="flex min-h-0 flex-col">
        <Preview run={run} />
      </TabsContent>

      <TabsContent value="details" className="min-h-0 overflow-y-auto [scrollbar-width:thin]">
        <Details task={task} run={run} tree={tree} people={people} />
      </TabsContent>
    </Tabs>
  );
}

function Preview({ run }: { run: Run | null }) {
  const [reload, setReload] = useState(0);
  const url = run?.preview_url;
  if (!url)
    return (
      <EmptyState
        icon={MonitorPlay}
        title={run && !["starting", "running", "waiting", "paused"].includes(run.status) ? "No preview" : "No preview yet"}
        description={
          !run
            ? "A running app shows up here once agents are deployed."
            : ["starting", "running", "waiting", "paused"].includes(run.status)
              ? "It appears here as soon as the lead agent has the app running."
              : "The run is over and its preview was shut down. Deploy again to bring it back."
        }
      />
    );
  const external = !url.startsWith("data:");
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b bg-subtle pr-1.5 pl-4">
        <span className="size-1.5 shrink-0 rounded-full bg-status-done" aria-hidden />
        <span className="ml-1 min-w-0 flex-1 truncate font-mono text-xs text-foreground-secondary">{external ? url.replace(/^https?:\/\//, "") : "preview"}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="size-6.5 text-foreground-secondary" aria-label="Reload the preview" onClick={() => setReload((n) => n + 1)}>
              <RotateCw strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reload</TooltipContent>
        </Tooltip>
        {external && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="size-6.5 text-foreground-secondary" asChild>
                <a href={url} target="_blank" rel="noreferrer" aria-label="Open the preview in a new tab">
                  <ExternalLink strokeWidth={1.5} />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open in a new tab</TooltipContent>
          </Tooltip>
        )}
      </div>
      <iframe key={reload} src={url} title="Preview of the running app" sandbox="allow-scripts allow-forms allow-same-origin" className="min-h-0 w-full flex-1 bg-background" />
    </>
  );
}

function Details({ task, run, tree, people }: Pick<InspectorProps, "task" | "run" | "tree" | "people">) {
  const agents = [...tree.byId.values()];
  const sources = new Map<string, number>();
  for (const a of agents) sources.set(a.source, (sources.get(a.source) ?? 0) + 1);
  return (
    <div className="grid grid-cols-1 gap-6 p-4">
      <section className="grid grid-cols-1 gap-2">
        <h2 className="type-title">Task</h2>
        {task.description ? (
          <p className="type-small whitespace-pre-wrap text-foreground-secondary">{task.description}</p>
        ) : (
          <p className="type-small text-muted-foreground">No description.</p>
        )}
        <dl className="mt-1 grid gap-0">
          <Row label="Assignee">
            <UserLabel user={task.assignee_id ? people.get(task.assignee_id) : null} />
          </Row>
          {task.required_expertise.length > 0 && <Row label="Expertise">{task.required_expertise.join(" · ")}</Row>}
        </dl>
      </section>

      <section className="grid gap-2">
        <h2 className="type-title">Run</h2>
        {run ? (
          <dl className="grid gap-0">
            <Row label="Status">
              <StatusBadge status={run.status} label={run.status === "waiting" ? "Waiting for an answer" : undefined} />
            </Row>
            <Row label="Deployed by">
              <UserLabel user={people.get(run.user_id) ?? null} />
            </Row>
            <Row label="Started">
              <time dateTime={run.created_at} className="text-13">
                <Digits>{formatDateTime(run.created_at)}</Digits>
              </time>
            </Row>
            {run.finished_at && (
              <Row label="Finished">
                <time dateTime={run.finished_at} className="text-13">
                  <Digits>{formatDateTime(run.finished_at)}</Digits>
                </time>
                <span className="text-muted-foreground">after {formatDuration(run.created_at, run.finished_at)}</span>
              </Row>
            )}
            <Row label="Agents">
              <span className="tabular-nums">{agents.length}</span>
              <span className="flex items-center gap-2.5 text-muted-foreground">
                {[...sources].map(([source, n]) => (
                  <span key={source} className="flex items-center gap-1 tabular-nums">
                    <SourceIcon source={source} />
                    {n}
                  </span>
                ))}
              </span>
            </Row>
            {run.preview_url && !run.preview_url.startsWith("data:") && (
              <Row label="Preview">
                <a href={run.preview_url} target="_blank" rel="noreferrer" className="truncate font-mono text-13 text-brand underline-offset-4 hover:underline">
                  {run.preview_url.replace(/^https?:\/\//, "")}
                </a>
              </Row>
            )}
            <Row label="Run">
              <span className="truncate font-mono text-13 text-muted-foreground">{run.id}</span>
            </Row>
            {run.error && (
              <Row label="Error">
                <span className="whitespace-pre-wrap text-status-failed">{run.error}</span>
              </Row>
            )}
          </dl>
        ) : (
          <p className="type-small text-muted-foreground">Not deployed yet.</p>
        )}
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-3 border-b py-1.5 last:border-b-0">
      <dt className="type-small w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="type-small flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">{children}</dd>
    </div>
  );
}

// ---- one agent ---------------------------------------------------------------------------------------

function AgentDetail({ agent, tree, log, people, decisions, onSelect, readOnly, viewerId }: InspectorProps & { agent: AgentNode }) {
  const status = nodeStatus(agent);
  const path = ancestry(tree, agent.id).slice(0, -1);
  const children = (tree.children.get(agent.id) ?? []).map((id) => tree.byId.get(id)!);
  // A waiting agent names its question and who was asked (`meta.decision_id`, `meta.asked_user_id`).
  const decisionId = typeof agent.meta?.decision_id === "string" ? agent.meta.decision_id : null;
  const askedId = typeof agent.meta?.asked_user_id === "string" ? agent.meta.asked_user_id : agent.owner_user_id;
  const decision = decisions.find((d) => (decisionId ? d.id === decisionId : d.context.node_id === agent.id));
  const owner = askedId ? people.get(askedId) : undefined;
  const now = nowLine(agent);
  // The card shows one tidy line; here the agent's own words are kept as written.
  const full = status === "paused" || status === "waiting" || !agent.summary ? now : agent.summary;
  const activity = typeof agent.meta?.activity === "string" ? agent.meta.activity : "";
  // An agent that reported progress shows that as "now"; its latest tool call goes underneath.
  const step = status === "running" && activity && agent.summary && agent.summary !== activity ? describeStep(activity) : null;
  // The answer is on its way: the agent stays "waiting" until the backend hands it over.
  const [answered, setAnswered] = useState<ID | null>(null);
  const own = log.filter((l) => l.node_id === agent.id);

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b pr-3 pl-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Back to the run" onClick={() => onSelect(null)}>
              <ArrowLeft strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Back to the run</TooltipContent>
        </Tooltip>
        <nav aria-label="Agent path" className="flex min-w-0 items-center gap-1 text-13 text-muted-foreground">
          {path.map((p) => (
            <Fragment key={p.id}>
              <button type="button" onClick={() => onSelect(p.id)} className="max-w-32 truncate rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
                {p.name}
              </button>
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
            </Fragment>
          ))}
          <span className="truncate font-medium text-foreground">{agent.name}</span>
        </nav>
      </div>

      <div className="max-h-[60%] shrink-0 overflow-y-auto border-b [scrollbar-width:thin]">
        <div className="grid grid-cols-1 gap-4 p-4">
          <header className="grid grid-cols-1 gap-1.5">
            <div className="flex items-center gap-2">
              <h2 className="type-section min-w-0 flex-1 truncate">{agent.name}</h2>
              <StatusBadge status={status} label={status === "waiting" && !decision ? (readOnly || !owner ? "Waiting for an answer" : `Waiting on ${firstName(owner)}`) : undefined} />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-muted-foreground">
              {agent.role && <span className="text-foreground-secondary">{agent.role}</span>}
              {agent.role && <span aria-hidden>·</span>}
              <span className="inline-flex items-center gap-1.5">
                <SourceIcon source={agent.source} tooltip={false} />
                {sourceLabel(agent.source)}
              </span>
              <span aria-hidden>·</span>
              <span>Started {formatDateTime(agent.created_at)}</span>
            </div>
          </header>

          {status === "waiting" && decision && !readOnly && (
            <section aria-label="Question for you" className="grid gap-3 rounded-lg border border-status-attention-border bg-status-attention-subtle p-3">
              <p className="type-title whitespace-pre-wrap text-status-attention-text">{decision.question}</p>
              <DecisionActions decision={decision} size="default" onAnswered={() => setAnswered(decision.id)} className="[&_input]:bg-background" />
            </section>
          )}
          {status === "waiting" && !decision && answered && <p className="type-small text-muted-foreground">Answer sent. {agent.name} picks it up in a moment.</p>}
          {status === "waiting" && !decision && !answered && decisionId && !readOnly && (
            <section aria-label="Question from this agent" className="grid gap-2 rounded-lg border border-status-attention-border bg-status-attention-subtle p-3">
              <p className="type-title whitespace-pre-wrap text-status-attention-text">{now}</p>
              <p className="type-small text-status-attention-text">{owner && owner.id !== viewerId ? `Waiting on ${firstName(owner)}` : "Waiting for an answer"}</p>
            </section>
          )}

          {agent.goal && (
            <Field label="Goal">
              <Fold text={agent.goal} lines={4} rich />
            </Field>
          )}
          <Field label={status === "done" ? "Result" : "Now"}>
            {full ? <Fold text={full} lines={8} rich /> : <p className="text-muted-foreground">Nothing reported yet.</p>}
            {step && (
              <p className="mt-1 flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
                {step.label && <span className={cn(step.mono ? "shrink-0" : "line-clamp-2")}>{step.label}</span>}
                {step.mono && <span className="line-clamp-2 min-w-0 rounded-sm bg-accent px-1.5 font-mono text-xs leading-5 break-all text-foreground-secondary">{step.mono}</span>}
              </p>
            )}
          </Field>

          {children.length > 0 && (
            <Field label={children.length === 1 ? "1 sub-agent" : `${children.length} sub-agents`}>
              <ul className="-mx-2 grid grid-cols-1">
                {children.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(c.id)}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      <StatusDot status={nodeStatus(c)} />
                      <span className="shrink-0 font-medium text-foreground">{c.name}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{nowLine(c)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Field>
          )}
        </div>
      </div>

      <RunLog entries={own} agents={tree.byId} userLabel={readOnly ? "Team" : "You"} empty="Nothing from this agent yet." className="flex-1" />
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-1">
      <h3 className="type-meta text-muted-foreground">{label}</h3>
      <div className="type-small text-foreground-secondary">{children}</div>
    </section>
  );
}

// ---- composer ----------------------------------------------------------------------------------------

function MessageLead({ run }: { run: Run }) {
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: (t: string) => api.runMessage(run.id, t),
    onSuccess: () => setText(""),
    onError: (e) => toast.error("The message did not go through", { description: (e as Error).message }),
  });
  const submit = () => {
    const t = text.trim();
    if (t && !send.isPending) send.mutate(t);
  };
  const finished = run.status === "done";
  return (
    <form
      className="shrink-0 border-t p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="rounded-lg border bg-background transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          aria-label="Message the lead agent"
          placeholder="Message the lead agent"
          className="max-h-40 min-h-0 resize-none border-0 px-3 pt-2 pb-0 shadow-none focus-visible:border-0 focus-visible:ring-0"
        />
        <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {finished ? "The run is finished. A message starts the lead again." : run.status === "paused" ? "Paused. The lead reads it when the run resumes." : "The lead reads it after its current step."}
          </span>
          <Button type="submit" size="icon-sm" disabled={!text.trim() || send.isPending} aria-label="Send">
            <ArrowUp strokeWidth={2} />
          </Button>
        </div>
      </div>
    </form>
  );
}
