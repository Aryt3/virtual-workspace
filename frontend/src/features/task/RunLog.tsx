import { ArrowDown } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentNode, ID, RunLogEntry } from "@/api/types";
import { formatTime } from "@/components/app";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

/** "bash: ls" and friends, as the runner writes them, split into the tool and the rest. */
function splitTool(text: string): { tool: string; rest: string } | null {
  const m = /^([a-z_]+): ?([\s\S]*)$/.exec(text);
  return m ? { tool: m[1], rest: m[2] } : null;
}

/** One tool call as a person would say it. `mono` is a command or path worth showing verbatim. */
export function describeStep(text: string): { label: string; mono?: string } {
  const t = splitTool(text);
  if (!t) return { label: text };
  switch (t.tool) {
    case "bash":
      return { label: "", mono: t.rest };
    case "read_file":
      return { label: "Reading", mono: t.rest };
    case "write_file":
      return { label: "Writing", mono: t.rest.replace(/\s*\(\d+ chars\)$/, "") };
    case "spawn_agent": {
      const m = /^(.*?) \((.*?)\): ([\s\S]*)$/.exec(t.rest);
      return { label: m ? `Started ${m[1]}${m[2] ? `, ${m[2]}` : ""}: ${m[3]}` : `Started ${t.rest}` };
    }
    case "report_progress":
      return { label: t.rest };
    case "ask_human":
      return { label: `Asked: ${t.rest}` };
    case "set_preview":
      return { label: `Opening the preview on port ${t.rest}` };
    default:
      return { label: text };
  }
}

/** Results that say nothing new ("Noted.", "Wrote 120 characters") stay out of the timeline. */
function resultText(text: string): string | null {
  const t = splitTool(text);
  if (!t) return text;
  if (t.rest.startsWith("Error:")) return t.rest;
  if (t.tool === "report_progress" || t.tool === "write_file") return null;
  if (t.tool === "ask_human") return t.rest.replace(/^The human answered: /, "Answer: ");
  return t.rest;
}

interface RunLogProps {
  entries: RunLogEntry[];
  /** Agents by id, to name each line. */
  agents: Map<ID, AgentNode>;
  /** Click on an agent's name. Omit inside one agent's own log, where names are left out. */
  onSelectAgent?(id: ID): void;
  /** How the person who messaged the lead is named: "You" for the team, "Team" on a shared link. */
  userLabel?: string;
  empty: string;
  className?: string;
}

export function RunLog({ entries, agents, onSelectAgent, userLabel = "You", empty, className }: RunLogProps) {
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [behind, setBehind] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const rows = entries.filter((e) => kindOf(e.kind) !== "result" || resultText(e.text) !== null);
  const shown = showAll ? rows : rows.slice(-MAX_ROWS);
  const last = rows[rows.length - 1]?.seq;

  const toEnd = (smooth = false) => {
    const el = box.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    setBehind(false);
  };
  useLayoutEffect(() => {
    if (atBottom.current) toEnd();
    else setBehind(true);
  }, [last]);
  // The panel can be resized or its tab shown again: keep the end in view if that is where we were.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => atBottom.current && toEnd());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className={cn("relative min-h-0", className)}>
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (atBottom.current) setBehind(false);
        }}
        className="h-full overflow-y-auto px-4 py-3"
        role="log"
        aria-label="Activity"
      >
        {rows.length > shown.length && (
          <Button variant="ghost" size="sm" className="mb-2 w-full text-muted-foreground" onClick={() => setShowAll(true)}>
            Show {rows.length - shown.length} earlier lines
          </Button>
        )}
        {rows.length === 0 && <p className="type-small px-0 py-1 text-muted-foreground">{empty}</p>}
        <ol className="grid gap-0.5">
          {shown.map((e, i) => {
            const prev = shown[i - 1];
            const who = e.kind === "user" ? "user" : (e.node_id ?? "run");
            const prevWho = prev ? (prev.kind === "user" ? "user" : (prev.node_id ?? "run")) : null;
            const head = who !== prevWho || formatTime(e.at) !== formatTime(prev!.at);
            const agent = e.node_id ? agents.get(e.node_id) : undefined;
            const name = e.kind === "user" ? userLabel : agent ? agent.name : "Run";
            return (
              <li key={e.seq} className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-2", head && i > 0 && "mt-2.5")}>
                {head && (
                  <>
                    <time dateTime={e.at} className="font-mono text-xs leading-5 text-muted-foreground">
                      {formatTime(e.at)}
                    </time>
                    {onSelectAgent && agent ? (
                      <button
                        type="button"
                        onClick={() => onSelectAgent(agent.id)}
                        className="justify-self-start rounded-sm text-13 font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        {name}
                      </button>
                    ) : (
                      <span className={cn("text-13 font-medium", !agent && e.kind !== "user" && "text-muted-foreground")}>{name}</span>
                    )}
                  </>
                )}
                <div className="col-start-2 min-w-0">
                  <Line entry={e} />
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      {behind && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            atBottom.current = true;
            toEnd(true);
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md"
        >
          <ArrowDown strokeWidth={1.5} />
          Latest
        </Button>
      )}
    </div>
  );
}

function Line({ entry }: { entry: RunLogEntry }) {
  const kind = kindOf(entry.kind);
  switch (kind) {
    case "call": {
      const step = describeStep(entry.text);
      return (
        <p className="flex min-w-0 items-baseline gap-1.5 text-13 text-foreground-secondary">
          {step.label && <span className={cn("min-w-0", step.mono ? "shrink-0" : "break-words whitespace-pre-wrap")}>{step.label}</span>}
          {step.mono && (
            <Fold text={step.mono} lines={2} className="min-w-0 flex-1 rounded-sm bg-accent px-1.5 font-mono text-xs leading-5 text-foreground" />
          )}
        </p>
      );
    }
    case "result": {
      const text = resultText(entry.text) ?? "";
      const failed = text.startsWith("Error:");
      return (
        <Fold
          text={text}
          lines={3}
          className={cn("border-l pl-2 font-mono text-xs leading-5", failed ? "border-status-failed-border text-status-failed" : "text-muted-foreground")}
        />
      );
    }
    case "thinking":
      return <Fold text={entry.text} lines={2} className="text-13 text-muted-foreground" />;
    case "system":
      return <p className="text-13 break-words whitespace-pre-wrap text-muted-foreground">{entry.text}</p>;
    case "user":
      return <p className="w-fit max-w-full rounded-md bg-accent px-2 py-1 text-13 break-words whitespace-pre-wrap">{entry.text}</p>;
    case "error":
      return <Fold text={entry.text} lines={4} className="text-13 text-status-failed" />;
    default:
      return <Fold text={entry.text} lines={8} className="text-13" />;
  }
}

const CLAMP: Record<number, string> = { 2: "line-clamp-2", 3: "line-clamp-3", 4: "line-clamp-4", 8: "line-clamp-[8]" };

/** Text folded to a few lines; a click opens it when there is more. */
function Fold({ text, lines, className }: { text: string; lines: 2 | 3 | 4 | 8; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setMore(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <p
      ref={ref}
      onClick={more || open ? () => setOpen((o) => !o) : undefined}
      title={more && !open ? "Show all" : undefined}
      className={cn("break-words whitespace-pre-wrap", !open && CLAMP[lines], (more || open) && "cursor-pointer", className)}
    >
      {text}
    </p>
  );
}
