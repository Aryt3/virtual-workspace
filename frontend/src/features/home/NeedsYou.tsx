import { Inbox } from "lucide-react";
import { Link } from "react-router-dom";
import type { Decision, Meeting, Task } from "@/api/types";
import { Digits, DecisionActions, DecisionContextLink, decisionKind, EmptyState, formatAgo, formatRange } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";

const SHOWN = 5;

/** My pending decisions, answerable right here. The inbox has the full context of each. */
export function NeedsYou({ decisions, loading, failed, tasks, meetings }: { decisions: Decision[]; loading: boolean; failed: boolean; tasks: Task[]; meetings: Meeting[] }) {
  if (loading)
    return (
      <div className="flex flex-col gap-2" aria-busy>
        <Skeleton className="h-28 rounded-lg" />
        <Skeleton className="h-28 rounded-lg" />
      </div>
    );
  if (failed) return <Panel><EmptyState icon={Inbox} title="Could not load what needs you" description="Check your connection and try again." /></Panel>;
  if (decisions.length === 0) return <Panel><EmptyState icon={Inbox} title="Nothing needs you" description="Agents will ask here." /></Panel>;

  const rest = decisions.length - SHOWN;
  return (
    <div className="flex flex-col gap-2">
      {decisions.slice(0, SHOWN).map((d) => (
        <DecisionCard key={d.id} decision={d} about={about(d, tasks, meetings)} />
      ))}
      {rest > 0 && (
        <Link to="/inbox" className="self-start px-1 text-13 text-brand underline-offset-4 hover:underline">
          {rest} more in your inbox
        </Link>
      )}
    </div>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border">{children}</div>;
}

/** The thing a decision is about, in a few words: the task's title, or the meeting and its slot. */
function about(d: Decision, tasks: Task[], meetings: Meeting[]): string | null {
  if (d.context.task_id) return tasks.find((t) => t.id === d.context.task_id)?.title ?? null;
  const m = d.context.meeting_id ? meetings.find((x) => x.id === d.context.meeting_id) : null;
  if (m) return m.slot_start ? `${m.title} · ${formatRange(m.slot_start, m.slot_end)}` : m.title;
  return null;
}

function DecisionCard({ decision: d, about }: { decision: Decision; about: string | null }) {
  const kind = decisionKind(d.kind);
  return (
    <article className="flex flex-col gap-2 rounded-lg border border-l-2 border-l-status-attention bg-card p-3 pl-[11px]">
      <div className="flex items-center gap-1.5">
        <span className="size-2 shrink-0 rounded-full bg-status-attention" aria-hidden />
        <span className="type-meta text-status-attention-text">{kind.label}</span>
        <time dateTime={d.created_at} className="ml-auto text-xs text-muted-foreground">
          <Digits>{formatAgo(d.created_at)}</Digits>
        </time>
      </div>
      <Link to={`/inbox/${d.id}`} className="type-title line-clamp-3 whitespace-pre-wrap outline-none hover:underline focus-visible:underline">
        {d.question}
      </Link>
      {about && about !== d.question && <p className="type-small -mt-1 truncate text-muted-foreground">{about}</p>}
      <div className="mt-1 flex items-end justify-between gap-3">
        <DecisionActions decision={d} size="sm" className="min-w-0 flex-1" />
        <DecisionContextLink decision={d} className="shrink-0 pb-1" />
      </div>
    </article>
  );
}
