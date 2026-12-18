import { ArrowDown, CircleAlert, CircleHelp, MessageSquare, Terminal } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentNode, ID, RunLogEntry } from "@/api/types";
import { formatDateTime, formatTime, SourceIcon } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { describeStep, resultText } from "./steps";

/*
 * The run's log as a compact timeline: time, who, then what they said and did. No bubbles.
 * Tool calls read as plain steps ("Writing index.html"), commands and output are mono, long output is folded.
 * It stays at the newest line while you are at the bottom, and leaves you alone once you scroll up.
 */

const MAX_ROWS = 400; // older rows are a click away; a long run would otherwise slow the panel down

type Kind = "message" | "thinking" | "call" | "result" | "system" | "user" | "error";

function kindOf(kind: string): Kind {
  if (kind === "tool_call" || kind === "tool") return "call";
  if (kind === "tool_result") return "result";
  if (kind === "system" || kind === "user" || kind === "thinking" || kind === "error") return kind;
  return "message";
}

/** One position per stream in the open run. Null is the overview; null top follows new entries. */
export type LogPositions = Map<ID | null, { top: number | null; first?: number; showAll: boolean }>;

interface RunLogProps {
  entries: RunLogEntry[];
  /** Agents by id, to name each line. */
  agents: Map<ID, AgentNode>;
  /** Only the run-wide stream links back to the graph. */
  onSelectAgent?(id: ID): void;
  highlight?: ID | null;
  onHighlight?(id: ID | null): void;
  positions?: LogPositions;
  agentId?: ID;
  logLoading?: boolean;
  logError?: boolean;
  /** Log entries carry a node ID but not the sender's identity. */
  userLabel?: string;
  empty: string;
  className?: string;
}

export function RunLog({
  entries, agents, onSelectAgent, highlight, onHighlight, positions, agentId, logLoading, logError, userLabel = "Team", empty, className,
}: RunLogProps) {
  const box = useRef<HTMLDivElement>(null);
  const [saved] = useState(() => positions?.get(agentId ?? null));
  const [showAll, setShowAll] = useState(saved?.showAll ?? false);
  const [first, setFirst] = useState(saved?.first);
  const top = useRef(saved?.top ?? null);
  const rows = useMemo(() => entries.filter((e) => kindOf(e.kind) !== "result" || resultText(e.text) !== null), [entries]);
  // Freeze the start while reading: the rolling limit must not remove a row under the reader.
  const index = first == null ? -1 : rows.findIndex((e) => e.seq === first);
  const shown = showAll ? rows : rows.slice(index < 0 ? -MAX_ROWS : index);
  const last = rows[rows.length - 1]?.seq;

  useLayoutEffect(() => {
    const el = box.current!;
    if (el.clientHeight) el.scrollTop = top.current ?? el.scrollHeight;
    return () => {
      positions?.set(agentId ?? null, { top: top.current, first, showAll });
    };
  }, [agentId, positions, first, showAll, last]);
  // A pane can be resized, or hidden while looking at the tree on a phone.
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight && top.current === null) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className={cn("relative min-h-0 overflow-hidden", className)}>
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.clientHeight) return;
          const following = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
          top.current = following ? null : el.scrollTop;
          setFirst(following ? undefined : shown[0]?.seq);
        }}
        className="h-full overflow-y-auto px-3 py-2 [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/50"
        role="log"
        aria-label="Activity"
        aria-busy={logLoading}
        tabIndex={0}
      >
        {logLoading && rows.length === 0 && (
          <div className="grid gap-2 p-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        )}
        {logError && <p className="type-small px-1 py-2 text-status-failed">Could not load the activity log.</p>}
        {rows.length > shown.length && (
          <Button variant="ghost" size="sm" className="mb-2 w-full text-muted-foreground" onClick={() => setShowAll(true)}>
            Show {rows.length - shown.length} earlier lines
          </Button>
        )}
        {!logLoading && !logError && rows.length === 0 && <p className="type-small px-1 py-2 text-muted-foreground">{empty}</p>}
        <ol className="grid grid-cols-1">
          {shown.map((e, i) => (
            <LogRow
              key={e.seq}
              entry={e}
              prev={shown[i - 1]}
              agent={e.node_id ? agents.get(e.node_id) : undefined}
              userLabel={userLabel}
              onSelectAgent={onSelectAgent}
              onHighlight={onHighlight}
              highlighted={!!highlight && highlight === e.node_id}
            />
          ))}
        </ol>
      </div>
      {first != null && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            top.current = null;
            setFirst(undefined);
          }}
          className="absolute right-3 bottom-2 shadow-md"
        >
          <ArrowDown strokeWidth={1.5} />
          Latest
        </Button>
      )}
    </div>
  );
}

const LogRow = memo(function LogRow({
  entry, prev, agent, userLabel, highlighted, onSelectAgent, onHighlight,
}: {
  entry: RunLogEntry;
  prev?: RunLogEntry;
  agent?: AgentNode;
  userLabel: string;
  highlighted: boolean;
} & Pick<RunLogProps, "onSelectAgent" | "onHighlight">) {
  const user = entry.kind === "user";
  const error = entry.kind === "error";
  const question = entry.kind === "question" || (entry.kind === "tool_call" && entry.text.startsWith("ask_human:"));
  const head = !prev || prev.node_id !== entry.node_id || (prev.kind === "user") !== user ||
    error || question || formatTime(entry.at) !== formatTime(prev.at);
  const name = user ? userLabel : agent?.name ?? "Run";
  const Icon = error ? CircleAlert : question ? CircleHelp : user ? MessageSquare : Terminal;
  const linked = !user && agent && onSelectAgent;
  return (
    <li
      className={cn(
        "relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5 rounded-md px-1.5 py-0.5 transition-colors",
        "before:absolute before:inset-y-0 before:left-4 before:w-px before:bg-border first:before:top-4 last:before:hidden",
        head && "pt-2 pb-1",
        highlighted && !user && "bg-brand-subtle",
      )}
      onMouseEnter={() => { if (linked) onHighlight?.(agent.id); }}
      onMouseLeave={() => { if (linked) onHighlight?.(null); }}
    >
      {head && (
        <>
          <span aria-hidden className={cn("relative flex size-5 items-center justify-center", highlighted && !user ? "bg-brand-subtle" : "bg-background")}>
            {agent && !user && !error && !question ? (
              <SourceIcon source={agent.source} tooltip={false} className={highlighted ? "text-brand" : undefined} />
            ) : (
              <Icon strokeWidth={1.75} className={cn("size-4 text-muted-foreground", error && "text-status-failed", question && "text-status-attention")} />
            )}
          </span>
          <div className="flex min-w-0 items-center justify-between gap-2">
            {linked ? (
              <button
                type="button"
                title={name}
                onClick={() => onSelectAgent(agent.id)}
                onFocus={() => onHighlight?.(agent.id)}
                onBlur={() => onHighlight?.(null)}
                className={cn("type-title min-w-0 truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring", highlighted && "text-brand")}
              >
                {name}
              </button>
            ) : <span className="type-title truncate" title={name}>{name}</span>}
            <time dateTime={entry.at} title={formatDateTime(entry.at)} className="shrink-0 font-mono text-xs text-muted-foreground">{formatTime(entry.at)}</time>
          </div>
        </>
      )}
      <div className="col-start-2 min-w-0 wrap-anywhere text-foreground-secondary">
        <Line entry={entry} />
      </div>
    </li>
  );
});

function Line({ entry }: { entry: RunLogEntry }) {
  const kind = kindOf(entry.kind);
  switch (kind) {
    case "call": {
      const step = describeStep(entry.text);
      return (
        <div className="text-13 text-foreground-secondary">
          <div className="flex min-w-0 items-baseline gap-1.5">
            {step.label && <span className={cn("min-w-0", step.mono ? "shrink-0" : "break-words whitespace-pre-wrap")}>{step.label}</span>}
            {step.mono && (
              <Fold text={step.mono} lines={2} className="min-w-0 flex-1 rounded-sm bg-accent px-1.5 font-mono text-xs leading-5 text-foreground" />
            )}
          </div>
          {step.detail && <Fold text={step.detail} lines={2} className="text-muted-foreground" />}
        </div>
      );
    }
    case "result": {
      const text = resultText(entry.text) ?? "";
      const failed = text.startsWith("Error:");
      return (
        <Fold
          text={text}
          lines={3}
          className={cn("border-l pl-2 font-mono text-xs leading-5", failed ? "border-status-failed text-foreground" : "text-foreground-secondary")}
        />
      );
    }
    case "thinking":
      return <Fold text={entry.text} lines={2} className="text-13 text-muted-foreground" />;
    case "system":
      return <p className="text-13 break-words whitespace-pre-wrap text-muted-foreground">{entry.text}</p>;
    case "user":
      return <p className="type-small whitespace-pre-wrap">{entry.text}</p>;
    case "error":
      return <Fold text={entry.text} lines={8} className="type-small mt-1 rounded-md border-l-2 border-status-failed bg-status-failed-subtle px-2 py-1 text-foreground" />;
    default:
      return <Fold text={entry.text} lines={8} rich className="text-13" />;
  }
}

const CLAMP: Record<number, string> = { 2: "line-clamp-2", 3: "line-clamp-3", 4: "line-clamp-4", 8: "line-clamp-[8]" };

// A split-pane resize changes which lines need a disclosure, even without a new log entry.
const measurements = new WeakMap<Element, () => void>();
let foldObserver: ResizeObserver | undefined;

/** Text folded to a few lines; a click opens it when there is more. */
export function Fold({ text, lines, rich, className }: { text: string; lines: 2 | 3 | 4 | 8; rich?: boolean; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setMore(el.scrollHeight > el.clientHeight + 1);
    measure();
    foldObserver ??= new ResizeObserver((entries) => {
      for (const entry of entries) measurements.get(entry.target)?.();
    });
    measurements.set(el, measure);
    foldObserver.observe(el);
    return () => {
      foldObserver?.unobserve(el);
      measurements.delete(el);
    };
  }, [text, open]);
  const toggle = more || open ? () => setOpen((o) => !o) : undefined;
  return (
    <p
      ref={ref}
      role={toggle ? "button" : undefined}
      tabIndex={toggle ? 0 : undefined}
      aria-expanded={toggle ? open : undefined}
      onKeyDown={(event) => {
        if (toggle && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          toggle();
        }
      }}
      onClick={toggle}
      title={toggle ? (open ? "Show less" : "Show all") : undefined}
      className={cn("wrap-anywhere whitespace-pre-wrap", !open && CLAMP[lines], toggle && "cursor-pointer focus-visible:outline-2 focus-visible:outline-ring", className)}
    >
      {rich ? <Rich text={text} /> : text}
    </p>
  );
}

/** Agents write a little Markdown. Show `code` and **emphasis** as such; leave everything else as typed. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
        part.length > 4 && part.startsWith("**") && part.endsWith("**") ? (
          <span key={i} className="font-medium">
            <Code text={part.slice(2, -2)} />
          </span>
        ) : (
          <Code key={i} text={part} />
        ),
      )}
    </>
  );
}

function Code({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`\n]+`)/g).map((part, i) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <code key={i} className="rounded-sm bg-accent px-1 font-mono text-xs font-normal">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}
