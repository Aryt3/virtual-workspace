/*
 * The runner writes each tool call as "tool: arguments" ("bash: ls", "write_file: /workspace/a.html (120 chars)").
 * These helpers turn such a line into what a person would say, for the log and for a node's "now" line.
 */

/** Split "bash: ls" into the tool and the rest. Null for ordinary text. */
export function splitTool(text: string): { tool: string; rest: string } | null {
  const m = /^([a-z_]+): ?([\s\S]*)$/.exec(text);
  return m ? { tool: m[1], rest: m[2] } : null;
}

export interface Step {
  /** Plain words: "Writing", "Started CSS writer". Empty for a bare command. */
  label: string;
  /** A command or path worth showing verbatim, in mono. */
  mono?: string;
  /** Long supporting text (a sub-agent's brief), shown folded. */
  detail?: string;
}

export function describeStep(text: string): Step {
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
      return m ? { label: `Started ${m[1]}${m[2] ? `, ${m[2]}` : ""}`, detail: m[3] } : { label: `Started ${t.rest}` };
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

/** The same step on one line, for a tree node. */
export function stepLine(text: string): string {
  const t = splitTool(text);
  const s = describeStep(text);
  if (t?.tool === "bash") return `$ ${t.rest}`;
  return [s.label, s.mono].filter(Boolean).join(" ");
}

/** What a tool answered, or null when it says nothing new ("Noted.", "Wrote 120 characters"). */
export function resultText(text: string): string | null {
  const t = splitTool(text);
  if (!t) return text;
  if (t.rest.startsWith("Error:")) return t.rest;
  if (t.tool === "report_progress" || t.tool === "write_file") return null;
  if (t.tool === "ask_human") return t.rest.replace(/^The human answered: /, "Answer: ");
  return t.rest;
}
