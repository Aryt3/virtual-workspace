import { useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "@/api/client";
import { useInbox, useTask, useUserMap } from "@/api/hooks";
import type { Decision } from "@/api/types";
import { Digits, DecisionActions, DecisionContextLink, decisionKind, EmptyState, PageHeader, formatAgo, formatDateTime, formatRange, StatusBadge, UserAvatarGroup, UserLabel } from "@/components/app";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";

/** Everything waiting on me: list on the left, the selected decision with its context and actions on the right. */
export function InboxPage() {
  const me = useMe();
  const nav = useNavigate();
  const { decisionId } = useParams();
  const inbox = useInbox(me.id); // kept live by the shell
  const items = inbox.data ?? [];
  const selected = items.find((d) => d.id === decisionId) ?? items[0] ?? null;

  if (inbox.isLoading)
    return (
      <div className="flex flex-col gap-2 p-6" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full max-w-md" />
        ))}
      </div>
    );
  if (inbox.isError) return <EmptyState icon={Inbox} title="Could not load your inbox" description="Check your connection and try again." />;
  if (items.length === 0) return <EmptyState icon={Inbox} title="Nothing needs you" description="Agents will ask here." />;

  return (
    <div className="grid h-full grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
      <section aria-label="Waiting on you" className="flex min-h-0 flex-col border-r">
        <PageHeader title="Inbox" meta={<span className="type-meta text-muted-foreground tabular-nums">{items.length}</span>} className="h-14 shrink-0 border-b px-4" />
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.map((d) => (
            <li key={d.id}>
              <InboxRow decision={d} selected={d.id === selected?.id} onSelect={() => nav(`/inbox/${d.id}`, { replace: true })} />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Decision" className="min-h-0 overflow-y-auto">
        {selected && <InboxDetail key={selected.id} decision={selected} />}
      </section>
    </div>
  );
}

function InboxRow({ decision: d, selected, onSelect }: { decision: Decision; selected: boolean; onSelect(): void }) {
  const kind = decisionKind(d.kind);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected}
      className={cn(
        "flex w-full items-start gap-3 border-b border-l-2 border-l-status-attention py-2.5 pr-4 pl-3.5 text-left outline-none transition-colors hover:bg-accent focus-visible:bg-accent",
        selected ? "bg-accent" : "bg-background",
      )}
    >
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-status-attention" aria-hidden />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="line-clamp-2 text-sm font-medium">{d.question}</span>
        <span className="flex items-center gap-1.5 text-13 text-muted-foreground">
          <kind.icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
          <span className="truncate">{kind.label}</span>
        </span>
      </span>
      <time dateTime={d.created_at} className="mt-0.5 shrink-0 text-xs text-muted-foreground">
        <Digits>{formatAgo(d.created_at)}</Digits>
      </time>
    </button>
  );
}

function InboxDetail({ decision: d }: { decision: Decision }) {
  const kind = decisionKind(d.kind);
  return (
    <article className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      <header className="grid gap-2">
        <div className="flex items-center gap-2 text-13 text-muted-foreground">
          <kind.icon className="size-4 text-status-attention" strokeWidth={1.5} aria-hidden />
          <span className="font-medium text-status-attention-text">{kind.label}</span>
          <span aria-hidden>·</span>
          <time dateTime={d.created_at}>
            <Digits>{formatDateTime(d.created_at)}</Digits>
          </time>
        </div>
        <h2 className="type-section whitespace-pre-wrap">{d.question}</h2>
      </header>

      <DecisionContext decision={d} />

      <DecisionActions decision={d} size="default" />
    </article>
  );
}

/** What the question is about: the task or the meeting, in a bordered block with a link to it. */
function DecisionContext({ decision: d }: { decision: Decision }) {
  const users = useUserMap();
  const task = useTask(d.context.task_id);
  const meeting = useQuery({
    queryKey: ["meeting", d.context.meeting_id],
    queryFn: () => api.meeting(d.context.meeting_id!),
    enabled: !!d.context.meeting_id,
    retry: false,
  });
  if (!d.context.task_id && !d.context.meeting_id) return null;
  const t = task.data;
  const m = meeting.data;
  return (
    <section aria-label="Context" className="rounded-lg border p-3">
      {d.context.task_id &&
        (t ? (
          <div className="grid gap-2">
            <div className="flex items-start justify-between gap-3">
              <p className="type-title">{t.title}</p>
              <span className="type-meta shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-foreground-secondary">{t.status.replace("_", " ")}</span>
            </div>
            {t.description && <p className="type-small line-clamp-4 whitespace-pre-wrap text-foreground-secondary">{t.description}</p>}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <UserLabel user={t.assignee_id ? users.get(t.assignee_id) : null} />
              {t.required_expertise.length > 0 && <span className="text-xs text-muted-foreground">{t.required_expertise.join(" · ")}</span>}
              <DecisionContextLink decision={d} className="ml-auto" />
            </div>
          </div>
        ) : task.isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p className="type-small text-muted-foreground">The task is no longer on the board.</p>
          </div>
        ))}
      {d.context.meeting_id &&
        (m ? (
          <div className="grid gap-2">
            <div className="flex items-start justify-between gap-3">
              <p className="type-title">{m.title}</p>
              <StatusBadge status={m.status} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-13 text-foreground-secondary">
                <Digits>{m.slot_start ? formatRange(m.slot_start, m.slot_end) : "No slot yet"}</Digits>
              </span>
              <UserAvatarGroup users={m.participant_ids.map((id) => users.get(id))} size={20} />
              <DecisionContextLink decision={d} className="ml-auto" />
            </div>
          </div>
        ) : meeting.isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : (
          <DecisionContextLink decision={d} />
        ))}
    </section>
  );
}
