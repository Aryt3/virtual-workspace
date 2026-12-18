import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CircleCheck, Inbox, ListChecks, MessageSquareText } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "@/api/client";
import { useInbox, useTask, useUserMap } from "@/api/hooks";
import type { Decision, TaskStatus } from "@/api/types";
import {
  Digits, DecisionActions, DecisionContextLink, decisionKind, responseType, EmptyState, PageHeader, formatAgo,
  formatDateTime, formatRange, getTimeZone, StatusBadge, UserAvatarGroup, UserLabel, zoneLabel,
} from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";

/** Everything waiting on me: list on the left, the selected decision with its context and actions on the right. */
export function InboxPage() {
  const me = useMe();
  const inbox = useInbox(me.id); // kept live by the shell
  const items = inbox.data ?? [];

  if (inbox.isLoading)
    return (
      <div className="flex flex-col gap-2 p-6" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-20 w-full max-w-md" />
        ))}
      </div>
    );
  if (inbox.isError && !inbox.data)
    return <EmptyState icon={Inbox} title="Could not load your inbox" action={<Button variant="outline" onClick={() => inbox.refetch()}>Try again</Button>} />;
  if (items.length === 0) return <EmptyState icon={Inbox} title="Nothing needs you" description="Agents will ask here." />;
  return <InboxView items={items} />;
}

function InboxView({ items }: { items: Decision[] }) {
  const nav = useNavigate();
  const { decisionId } = useParams();
  const list = useRef<HTMLUListElement>(null);
  const detail = useRef<HTMLElement>(null);
  const returnTo = useRef<HTMLAnchorElement | null>(null);
  const nextFocus = useRef<"list" | "answer" | null>(null);
  const [compact, setCompact] = useState(true);
  // Don't mount answer controls in a hidden pane: they suppress incoming decision toasts.
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const resize = () => setCompact(el.clientWidth < 680);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new decision is prepended live. Keep the open question in place while the
  // reader is typing or picking a delegate, even on the unqualified /inbox route.
  const [reading, setReading] = useState<string>();
  const selected = items.find((d) => d.id === decisionId) ?? (compact ? null : items.find((d) => d.id === reading) ?? items[0]);
  const focusAnswer = () => detail.current?.querySelector<HTMLElement>("[data-slot=decision-actions] :is(textarea,button):enabled")?.focus();
  const focusList = () => {
    const current = list.current?.querySelector<HTMLAnchorElement>("a[aria-current]");
    (current ?? (returnTo.current?.isConnected ? returnTo.current : list.current?.querySelector("a")))?.focus();
  };
  useLayoutEffect(() => {
    if (nextFocus.current === "answer" && selected) focusAnswer();
    if (nextFocus.current === "list") focusList();
    nextFocus.current = null;
  }, [decisionId, selected?.id, compact]);

  function move(e: KeyboardEvent<HTMLAnchorElement>, index: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = items[to];
    if (!next) return;
    list.current?.children[to]?.querySelector("a")?.focus();
    if (!compact) nav(`/inbox/${next.id}`, { replace: true });
  }

  return (
    <div ref={measure} className={cn("grid h-full grid-rows-1", compact ? "grid-cols-1" : "grid-cols-[clamp(18rem,36%,25rem)_minmax(0,1fr)]")}>
      <section aria-label="Waiting on you" className={cn("min-h-0 flex-col", compact && selected ? "hidden" : "flex", !compact && "border-r")}>
        <PageHeader
          title="Needs you"
          meta={<span className="type-meta rounded-md bg-status-attention-subtle px-1.5 py-0.5 text-status-attention-text tabular-nums">{items.length}</span>}
          className="h-14 shrink-0 border-b px-4"
        />
        <ul ref={list} className="min-h-0 flex-1 overflow-y-auto">
          {items.map((d, i) => (
            <InboxRow
              key={d.id}
              decision={d}
              selected={d.id === selected?.id}
              onKeyDown={(e) => move(e, i)}
              onOpen={(link, keyboard) => {
                returnTo.current = link;
                if (!keyboard) return;
                if (selected?.id === d.id) focusAnswer();
                else nextFocus.current = "answer";
              }}
            />
          ))}
        </ul>
        <p className="hidden shrink-0 border-t px-4 py-2.5 text-xs text-muted-foreground pointer-fine:block">
          <kbd>↑ ↓</kbd> Move <kbd className="ml-3">Enter</kbd> Answer <kbd className="ml-3">Esc</kbd> List
        </p>
      </section>
      {selected && (
        <section
          key={selected.id}
          ref={detail}
          aria-label="Decision"
          className="@container min-h-0 overflow-y-auto"
          onFocusCapture={() => setReading(selected.id)}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
            e.preventDefault();
            if (compact) {
              nextFocus.current = "list";
              nav("/inbox", { replace: true });
            } else focusList();
          }}
        >
          {compact && (
            <div className="flex h-12 items-center border-b px-2 [@media(max-height:32rem)]:h-10">
              <Button asChild variant="ghost" size="sm">
                <Link to="/inbox" replace onClick={() => { nextFocus.current = "list"; }}>
                  <ArrowLeft strokeWidth={1.5} aria-hidden />
                  Back to inbox
                </Link>
              </Button>
            </div>
          )}
          <InboxDetail decision={selected} onAnswered={() => { nextFocus.current = "list"; }} />
        </section>
      )}
    </div>
  );
}

interface InboxRowProps {
  decision: Decision;
  selected: boolean;
  onOpen(link: HTMLAnchorElement, keyboard: boolean): void;
  onKeyDown(e: KeyboardEvent<HTMLAnchorElement>): void;
}

/** The same agent can ask for a choice or a written answer. Show the interaction before opening it. */
function ResponseLabel({ decision }: { decision: Decision }) {
  const label = responseType(decision);
  const Icon = label === "Written reply" ? MessageSquareText : label === "Approval" ? CircleCheck : ListChecks;
  return (
    <span className={cn(
      "type-meta inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1",
      label === "Written reply" ? "bg-brand-subtle text-brand-hover" : "bg-status-attention-subtle text-status-attention-text",
    )}>
      <Icon className="size-3.5" strokeWidth={2} aria-hidden />
      {label}
    </span>
  );
}

function InboxRow({ decision: d, selected, onOpen, onKeyDown }: InboxRowProps) {
  const kind = decisionKind(d.kind);
  return (
    <li
      className={cn(
        "relative grid grid-cols-1 border-b border-l-2 py-3 pr-4 pl-3.5 transition-colors",
        selected ? "border-l-brand bg-brand-subtle/70" : "border-l-transparent hover:bg-subtle",
      )}
    >
      <Link
        to={`/inbox/${d.id}`}
        replace
        onKeyDown={onKeyDown}
        onClick={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) onOpen(e.currentTarget, e.detail === 0);
        }}
        aria-current={selected ? "page" : undefined}
        className="grid grid-cols-1 gap-1.5 outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
      >
        <span className="type-meta flex min-w-0 items-center gap-2 text-foreground-secondary">
          <ResponseLabel decision={d} />
          <span className="truncate">{kind.label}</span>
          <time dateTime={d.created_at} title={formatDateTime(d.created_at)} className="ml-auto shrink-0 text-xs text-muted-foreground">
            <Digits>{formatAgo(d.created_at)}</Digits>
          </time>
        </span>
        <span className="type-title line-clamp-3 wrap-anywhere">{d.question}</span>
      </Link>
    </li>
  );
}

function InboxDetail({ decision: d, onAnswered }: { decision: Decision; onAnswered(): void }) {
  const kind = decisionKind(d.kind);
  return (
    <article className="mx-auto flex max-w-2xl flex-col gap-5 p-4 wrap-anywhere @md:gap-6 @md:p-6 @xl:py-8 [@media(max-height:32rem)]:gap-3! [@media(max-height:32rem)]:py-3!">
      <header className="grid gap-3 [@media(max-height:32rem)]:gap-1">
        <div className="flex flex-wrap items-center gap-2 text-13 text-muted-foreground">
          <ResponseLabel decision={d} />
          <span className="font-medium text-foreground-secondary">{kind.label}</span>
          <time dateTime={d.created_at} className="ml-auto text-xs">
            <Digits>{formatDateTime(d.created_at)}</Digits>
          </time>
        </div>
        <h2 className="type-section whitespace-pre-wrap text-pretty @md:type-page [@media(max-height:32rem)]:type-section!">{d.question}</h2>
      </header>

      {d.options.length ? (
        <div className="divide-y rounded-lg border">
          <DecisionContext decision={d} />
          <DecisionActions decision={d} size="default" optionIcons onAnswered={onAnswered} className="p-3 @md:p-4" />
        </div>
      ) : (
        <>
          <DecisionContext decision={d} />
          <DecisionActions decision={d} size="default" onAnswered={onAnswered} />
        </>
      )}
    </article>
  );
}

const TASK_STATUS: Record<TaskStatus, string> = {
  backlog: "Backlog", todo: "To do", in_progress: "In progress", review: "Review", done: "Done",
};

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
    <section aria-label="Context" className={cn(
      "bg-subtle p-3 @md:p-4 [@media(max-height:32rem)]:py-2!",
      d.options.length ? "rounded-t-lg" : "rounded-lg border",
    )}>
      {d.context.task_id &&
        (t ? (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <UserLabel user={t.assignee_id ? users.get(t.assignee_id) : null} />
              <span className="type-small border-l border-border-strong pl-3 text-foreground-secondary">{TASK_STATUS[t.status]}</span>
              <DecisionContextLink decision={d} className="ml-auto" />
            </div>
            {!d.question.includes(t.title) && <h3 className="type-title">{t.title}</h3>}
            {t.description && !d.question.includes(t.description) && (
              <p className={cn("type-body whitespace-pre-wrap text-foreground-secondary", d.kind === "agent_blocked" && "[@media(max-height:32rem)]:sr-only")}>
                {t.description}
              </p>
            )}
            {d.kind === "task_offer" && t.required_expertise.some((skill) => !d.question.includes(skill)) && (
              <p className="type-small text-muted-foreground">Skills: {t.required_expertise.join(", ")}</p>
            )}
          </div>
        ) : task.isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : (
          <p className="type-small text-muted-foreground">Could not load the task. <DecisionContextLink decision={d} /></p>
        ))}
      {d.context.meeting_id &&
        (m ? (
          <div className="grid gap-3">
            {!d.question.includes(m.title) && <h3 className="type-title">{m.title}</h3>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {m.slot_start ? (
                <time dateTime={m.slot_start} className="type-title">
                  <Digits>{formatRange(m.slot_start, m.slot_end)}</Digits> · {zoneLabel(getTimeZone())}
                </time>
              ) : <span className="type-small text-muted-foreground">No slot yet</span>}
              <StatusBadge status={m.status} label={m.status === "confirming" ? "Proposed" : undefined} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <UserAvatarGroup users={m.participant_ids.map((id) => users.get(id))} size={24} />
              {m.organizer_id && users.has(m.organizer_id) && (
                <span className="type-small text-foreground-secondary">Organized by {users.get(m.organizer_id)?.name}</span>
              )}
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
