import { ArrowLeft, ChevronRight, CircleAlert, ExternalLink, MonitorPlay, RotateCw } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isActiveRun } from "@/api/hooks";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { questionFor, waitingLabel } from "@/lib/run-status";
import { cn } from "@/lib/utils";
import { MessageLead } from "./MessageLead";
import { Fold, RunLog, type LogPositions } from "./RunLog";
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
  highlight?: ID | null;
  onHighlight?(id: ID | null): void;
  logLoading?: boolean;
  logError?: boolean;
  /** My pending decisions; the ones an agent of this run is waiting on can be answered here. */
  decisions: Decision[];
  /** A share link or historical attempt: no composer, no answers. */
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
  return !run.demo && (run.preview_live ?? !!run.preview_url);
}

export function Inspector(props: InspectorProps) {
  return <RunInspector key={props.run?.id ?? props.task.id} {...props} />;
}

type RunProps = InspectorProps & { positions: LogPositions };

function RunInspector(props: InspectorProps) {
  const { run, selected, readOnly, onSelect, onHighlight } = props;
  const viewerId = readOnly ? undefined : props.viewerId;
  const decisions = viewerId && isActiveRun(run)
    ? props.decisions.filter((d) => d.user_id === viewerId && (!d.context.run_id || d.context.run_id === run?.id))
    : [];
  const [positions] = useState<LogPositions>(() => new Map());
  const select = useCallback((id: ID | null) => {
    onHighlight?.(null);
    onSelect(id);
  }, [onHighlight, onSelect]);
  const pane = { ...props, decisions, viewerId, onSelect: select, positions };
  return (
    <aside className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background [container-type:size]" aria-label="Inspector">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <Overview {...pane} />
        {selected && <AgentDetail key={selected.id} {...pane} agent={selected} />}
      </div>
      {viewerId && canMessage(run) && <MessageLead key={viewerId} run={run} viewerId={viewerId} />}
      {run?.demo && (
        <p className="type-small shrink-0 border-t bg-subtle px-4 py-2 text-muted-foreground">Sample run · No live agents or preview.</p>
      )}
    </aside>
  );
}

// ---- nothing selected: the run ------------------------------------------------------------------------

type Tab = "activity" | "preview" | "details";

function questionText(agent: AgentNode, decision: Decision) {
  const prefix = `${agent.name}:`;
  return decision.question.startsWith(prefix) ? decision.question.slice(prefix.length).trim() || decision.question : decision.question;
}

function Overview({
  task, run, tree, log, people, decisions, selected, onSelect, readOnly, viewerId, highlight, onHighlight, positions, logLoading, logError,
}: RunProps) {
  const [tab, setTab] = useState<Tab>("activity");
  // Auto-open a newly available preview only while watching the run, before any explicit navigation.
  const preview = !!(run?.preview_url && hasContainer(run));
  const picked = useRef(preview);
  useEffect(() => {
    if (selected) picked.current = true;
    if (preview && !picked.current) {
      picked.current = true;
      onHighlight?.(null);
      setTab("preview");
    }
  }, [preview, selected, onHighlight]);
  // Keep the tab in memory without running a hidden iframe or rendering two activity streams.
  if (selected) return null;
  const asking = [...tree.byId.values()].filter((agent) => nodeStatus(agent) === "waiting").flatMap((agent) => {
    const decision = questionFor(agent, decisions);
    return decision ? [{ agent, decision }] : [];
  });

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        picked.current = true;
        onHighlight?.(null);
        setTab(v as Tab);
      }}
      className="min-h-0 flex-1 gap-0"
    >
      <div className="flex h-12 shrink-0 items-center border-b px-3 [@container(height<28rem)]:h-9">
        <TabsList variant="line" className="gap-4 p-0 group-data-[orientation=horizontal]/tabs:h-full">
          <TabsTrigger value="activity" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Activity
          </TabsTrigger>
          <TabsTrigger value="preview" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Preview
            {preview && <span className="size-1.5 rounded-full bg-status-done" role="img" aria-label="Live" />}
          </TabsTrigger>
          <TabsTrigger value="details" className="flex-none px-1 group-data-[orientation=horizontal]/tabs:after:bottom-0">
            Details
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="activity" className="flex min-h-0 flex-col overflow-hidden">
        <div className="max-h-[45%] shrink-0 overflow-y-auto empty:hidden [scrollbar-width:thin]">
          {asking.map(({ agent, decision }) => (
            <button
              key={decision.id}
              type="button"
              onClick={() => onSelect(agent.id)}
              onMouseEnter={() => onHighlight?.(agent.id)}
              onMouseLeave={() => onHighlight?.(null)}
              onFocus={() => onHighlight?.(agent.id)}
              onBlur={() => onHighlight?.(null)}
              className="flex w-full items-start gap-2 border-b border-status-attention-border bg-status-attention-subtle px-4 py-3 text-left text-status-attention-text outline-none transition-colors hover:bg-status-attention-border/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset [@container(height<28rem)]:py-1.5"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-status-attention" strokeWidth={2} aria-hidden />
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="type-title flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate">{agent.name} needs you</span>
                  <span className="type-meta">Answer</span>
                  <ChevronRight className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
                </span>
                <span className="type-small line-clamp-2 wrap-anywhere first-letter:uppercase [@container(height<28rem)]:line-clamp-1">{questionText(agent, decision)}</span>
              </span>
            </button>
          ))}
          {run?.status === "failed" && run.error && (
            <div className="border-b border-status-failed-border bg-status-failed-subtle px-4 py-3">
              <p className="type-title mb-1 flex items-center gap-1.5"><CircleAlert className="size-4 text-status-failed" aria-hidden />Run failed</p>
              <p className="type-small wrap-anywhere whitespace-pre-wrap">{run.error}</p>
            </div>
          )}
        </div>
        <RunLog
          entries={log}
          agents={tree.byId}
          onSelectAgent={onSelect}
          highlight={highlight}
          onHighlight={onHighlight}
          positions={positions}
          logLoading={logLoading}
          logError={logError}
          empty={run ? (isActiveRun(run) && !run.demo ? "The log fills in as agents work." : "No activity recorded.") : readOnly ? "Nothing has run yet." : "Deploy agents and their work shows up here, line by line."}
          className="flex-1"
        />
      </TabsContent>

      <TabsContent value="preview" className="flex min-h-0 flex-col overflow-y-auto">
        <Preview run={run} />
      </TabsContent>

      <TabsContent value="details" className="min-h-0 overflow-y-auto [scrollbar-width:thin]">
        <Details task={task} run={run} tree={tree} people={people} decisions={decisions} viewerId={viewerId} />
      </TabsContent>
    </Tabs>
  );
}

function Preview({ run }: { run: Run | null }) {
  const [reload, setReload] = useState(0);
  const url = run && hasContainer(run) && run.preview_url;
  if (!url)
    return (
      <EmptyState
        icon={MonitorPlay}
        title={run && (run.demo || !isActiveRun(run)) ? "No preview" : "No preview yet"}
        description={
          !run
            ? "A running app shows up here once agents are deployed."
            : run.demo || !isActiveRun(run)
              ? "There’s no live preview for this run."
              : "It appears here as soon as the lead agent has the app running."
        }
        className="[@container(height<28rem)]:min-h-32 [@container(height<28rem)]:gap-1 [@container(height<28rem)]:p-2"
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

function Details({ task, run, tree, people, decisions, viewerId }: Pick<InspectorProps, "task" | "run" | "tree" | "people" | "decisions" | "viewerId">) {
  const agents = [...tree.byId.values()];
  const waiting = new Set(agents.filter((a) => nodeStatus(a) === "waiting").map((a) => waitingLabel(a, decisions, people, viewerId)));
  const waitingFor = waiting.has("Needs you") ? "Needs you" : waiting.size === 1 ? [...waiting][0] : "Needs input";
  const sources = new Map<string, number>();
  for (const a of agents) sources.set(a.source, (sources.get(a.source) ?? 0) + 1);
  return (
    <div className="grid grid-cols-1 gap-6 p-4 wrap-anywhere">
      <section className="grid grid-cols-1 gap-2">
        <h2 className="type-section">Task</h2>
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

      <section className="grid grid-cols-1 gap-2">
        <h2 className="type-section">Run</h2>
        {run ? (
          <dl className="grid gap-0">
            <Row label="Status">
              <StatusBadge status={run.status} label={run.status === "waiting" ? waitingFor : undefined} className="h-auto min-h-5 max-w-full whitespace-normal" />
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
                <span className="text-muted-foreground"><Digits>{`after ${formatDuration(run.created_at, run.finished_at)}`}</Digits></span>
              </Row>
            )}
            <Row label="Agents">
              <span className="tabular-nums">{agents.length}</span>
              <span className="flex flex-wrap items-center gap-2.5 text-muted-foreground">
                {[...sources].map(([source, n]) => (
                  <span key={source} className="flex items-center gap-1 tabular-nums">
                    <SourceIcon source={source} />
                    {n}
                  </span>
                ))}
              </span>
            </Row>
            {hasContainer(run) && run.preview_url && !run.preview_url.startsWith("data:") && (
              <Row label="Preview">
                <a href={run.preview_url} target="_blank" rel="noreferrer" className="truncate font-mono text-13 text-brand underline-offset-4 hover:underline">
                  {run.preview_url.replace(/^https?:\/\//, "")}
                </a>
              </Row>
            )}
            <Row label="Run ID">
              <span className="font-mono text-13 text-foreground-secondary">{run.id}</span>
            </Row>
            {run.error && (
              <Row label="Error">
                <span className="whitespace-pre-wrap">{run.error}</span>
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
      <dd className="type-small flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 [&>*]:max-w-full">{children}</dd>
    </div>
  );
}

// ---- one agent ---------------------------------------------------------------------------------------

function AgentDetail({
  agent, tree, log, people, decisions, onSelect, onHighlight, highlight, viewerId, positions, logLoading, logError,
}: RunProps & { agent: AgentNode }) {
  const status = nodeStatus(agent);
  const path = ancestry(tree, agent.id).slice(0, -1);
  const children = (tree.children.get(agent.id) ?? []).map((id) => tree.byId.get(id)!);
  const decision = status === "waiting" ? questionFor(agent, decisions) : undefined;
  const label = (node: AgentNode) => nodeStatus(node) === "waiting" ? waitingLabel(node, decisions, people, viewerId) : undefined;
  const now = nowLine(agent);
  // The card shows one tidy line; here the agent's own words are kept as written.
  const full = agent.summary || now;
  const activity = typeof agent.meta?.activity === "string" ? agent.meta.activity : "";
  // An agent that reported progress shows that as "now"; its latest tool call goes underneath.
  const step = status === "running" && activity && agent.summary && agent.summary !== activity ? describeStep(activity) : null;
  const own = log.filter((l) => l.node_id === agent.id);
  const question = useRef<HTMLElement>(null);
  // Bring the answer into the viewport on selection, including when the question is much longer than the pane.
  useLayoutEffect(() => {
    const control = question.current?.querySelector<HTMLElement>("input, textarea, button");
    if (!control || document.activeElement?.matches("input, textarea")) return;
    control.scrollIntoView({ block: "nearest" });
    if (document.activeElement?.matches(":focus-visible")) control.focus({ preventScroll: true });
  }, [decision?.id]);

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b pr-3 pl-2 [@container(height<28rem)]:h-9">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Back to the run" onClick={() => onSelect(null)}>
              <ArrowLeft strokeWidth={1.5} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Back to the run</TooltipContent>
        </Tooltip>
        <nav aria-label="Agent path" className="type-small flex min-w-0 items-center gap-1 overflow-x-auto p-1 text-muted-foreground [scrollbar-width:thin]">
          {path.map((p) => (
            <Fragment key={p.id}>
              <button
                type="button"
                title={p.name}
                onClick={() => onSelect(p.id)}
                onMouseEnter={() => onHighlight?.(p.id)}
                onMouseLeave={() => onHighlight?.(null)}
                onFocus={() => onHighlight?.(p.id)}
                onBlur={() => onHighlight?.(null)}
                className={cn("min-w-10 max-w-32 truncate rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50", highlight === p.id && "text-brand")}
              >
                {p.name}
              </button>
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
            </Fragment>
          ))}
          <span className="min-w-16 truncate font-medium text-foreground" title={agent.name}>{agent.name}</span>
        </nav>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:thin]">
        <div className="grid max-h-[60%] shrink-0 grid-cols-1 gap-4 overflow-y-auto border-b p-4 wrap-anywhere [scrollbar-width:thin] [@container(height<28rem)]:max-h-none [@container(height<28rem)]:gap-2 [@container(height<28rem)]:p-2">
          <header className="grid grid-cols-1 gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="type-section min-w-0 flex-1 basis-24">{agent.name}</h2>
              <StatusBadge status={status} label={label(agent)} className="h-auto min-h-5 max-w-full whitespace-normal" />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-muted-foreground">
              {agent.role && <span className="text-foreground-secondary">{agent.role}</span>}
              {agent.role && <span aria-hidden>·</span>}
              <span className="inline-flex items-center gap-1.5">
                <SourceIcon source={agent.source} tooltip={false} />
                {sourceLabel(agent.source)}
              </span>
              <span aria-hidden>·</span>
              <time dateTime={agent.created_at}>Started <Digits>{formatDateTime(agent.created_at)}</Digits></time>
            </div>
          </header>

          {status === "waiting" && (decision || now) && (
            <section
              ref={question}
              aria-label={decision ? "Question for you" : "Question from this agent"}
              className="grid grid-cols-1 gap-3 rounded-lg border border-status-attention-border bg-status-attention-subtle p-3 [@container(height<28rem)]:-order-1 [@container(height<28rem)]:gap-1.5 [@container(height<28rem)]:p-2"
            >
              <p className="type-title whitespace-pre-wrap text-status-attention-text first-letter:uppercase">{decision ? questionText(agent, decision) : now}</p>
              {decision && (
                <DecisionActions
                  key={decision.id}
                  decision={decision}
                  size="sm"
                  className="[&_textarea]:max-h-[clamp(2rem,15cqh,8rem)] [&_textarea]:min-h-8 [&_textarea]:py-1 [&_button]:min-h-8 [&_button]:max-w-full [&_button]:whitespace-normal"
                />
              )}
            </section>
          )}

          {status !== "waiting" && status !== "paused" && (
            <Field label={status === "done" ? "Result" : status === "failed" || status === "stopped" ? "Last update" : "Now"}>
              {full ? <Fold text={full} lines={8} rich className={status === "failed" ? "text-foreground" : undefined} /> : <p className="text-muted-foreground">Nothing reported yet.</p>}
              {step && (
                <p className="mt-1 flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
                  {step.label && <span className={cn(step.mono ? "shrink-0" : "line-clamp-2")}>{step.label}</span>}
                  {step.mono && <span className="line-clamp-2 min-w-0 rounded-sm bg-accent px-1.5 font-mono text-xs leading-5 break-all text-foreground-secondary">{step.mono}</span>}
                </p>
              )}
            </Field>
          )}
          {agent.goal && (
            <Field label="Goal">
              <Fold text={agent.goal} lines={4} rich />
            </Field>
          )}
          {children.length > 0 && (
            <Field label={children.length === 1 ? "1 sub-agent" : `${children.length} sub-agents`}>
              <ul className="-mx-2 grid grid-cols-1">
                {children.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(c.id)}
                      onMouseEnter={() => onHighlight?.(c.id)}
                      onMouseLeave={() => onHighlight?.(null)}
                      onFocus={() => onHighlight?.(c.id)}
                      onBlur={() => onHighlight?.(null)}
                      className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50", highlight === c.id && "bg-brand-subtle")}
                    >
                      <StatusDot status={nodeStatus(c)} label={label(c)} />
                      <span className="max-w-1/2 shrink-0 truncate font-medium text-foreground" title={c.name}>{c.name}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{label(c) ?? nowLine(c)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Field>
          )}
        </div>
        <RunLog
          entries={own}
          agents={tree.byId}
          agentId={agent.id}
          positions={positions}
          logLoading={logLoading}
          logError={logError}
          empty="Nothing from this agent yet."
          className="flex-1 [@container(height<28rem)]:min-h-44"
        />
      </div>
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
