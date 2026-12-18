import { CalendarOff, Check, Info, Lock, X } from "lucide-react";
import type { ReactNode } from "react";
import { firstName } from "@/api/hooks";
import type { Meeting, User } from "@/api/types";
import { UserAvatar } from "@/components/app";
import { paFacts, type PaFacts } from "./model";
import { ManagerMark } from "./timeline";

const PA_KIND: Record<string, string> = { builtin: "Built-in assistant", dots: "Dots", grok: "Grok" };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** What was handed over, said calmly: where the free time is, not how many pieces it came in. */
const freeTime = (shared: number, days: string[]) => (shared === 0 ? "No free time" : days.length === 1 ? `Free time on ${days[0]}` : days.length > 1 ? `Free time on ${days.length} days` : "Free time");

/**
 * The product's central idea, made visible: the manager cannot see a calendar, and each PA hands over free
 * time and nothing else. One card for the manager, one per PA.
 */
export function WhoKnowsWhat({ meeting, people, room = false, known, askedMe }: { meeting?: Meeting; people: User[]; room?: boolean; known?: PaFacts[]; askedMe?: string }) {
  const facts: PaFacts[] = meeting ? paFacts(meeting, people) : (known ?? people.map((user) => ({ user, shared: null, days: [], standIn: null, answer: null })));
  const total = facts.reduce((n, f) => n + (f.shared ?? 0), 0);
  const days = [...new Set(facts.flatMap((f) => f.days))];
  const answered = facts.filter((f) => f.shared !== null).length;
  return (
    <div className="grid content-start gap-3">
      <div>
        <h2 className="type-title">Who knows what</h2>
        <p className="mt-0.5 text-13 text-muted-foreground">
          {room ? "Everyone here reads the room. Only free time leaves a calendar." : "Each PA answers the manager privately. Only free time leaves a calendar."}
        </p>
      </div>

      <Card>
        <div className="flex items-center gap-2.5">
          <ManagerMark size={24} />
          {/* The point of the card is what the manager cannot do, so that is its headline. */}
          <div className="min-w-0 flex-1">
            <p className="text-13 font-medium">No calendar access</p>
            <p className="text-xs text-muted-foreground">Manager · {meeting ? "for this meeting only" : "keeps the room moving"}</p>
          </div>
          <CalendarOff className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        </div>
        <Facts>
          <Fact label="Knows">
            {answered > 0 ? `${freeTime(total, days)} from ${plural(answered, "PA")}${room && !meeting ? ", and what is said here" : ""}` : room ? "What is said in the room" : <span className="text-muted-foreground">Nothing yet</span>}
          </Fact>
        </Facts>
      </Card>

      {facts.map((f) => (
        <Card
          key={f.user.id}
          footer={
            <p className="bg-hatch border-t px-3 py-1.5 text-xs text-foreground-secondary">
              <span className="text-muted-foreground">Kept private:</span> event names, people, places
            </p>
          }
        >
          <div className="flex items-center gap-2.5">
            <UserAvatar user={f.user} size={24} pa />
            <div className="min-w-0 flex-1">
              <p className="truncate text-13 font-medium">{firstName(f.user)}’s PA</p>
              <p className="truncate text-xs text-muted-foreground">{PA_KIND[f.user.pa_kind] ?? f.user.pa_kind}</p>
            </div>
            <Lock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-label="Private calendar" />
          </div>
          <Facts>
            <Fact label="Shared">
              {f.shared === null ? <span className="text-muted-foreground">{meeting ? "Nothing yet" : "Free time, when asked"}</span> : freeTime(f.shared, f.days)}
            </Fact>
            {f.answer && (
              <Fact label="Answer">
                {f.answer === "asked" && f.user.id === askedMe ? <span className="text-status-attention-text">Waiting for you</span> : <Answer answer={f.answer} />}
              </Fact>
            )}
          </Facts>
          {f.standIn && (
            <p className="mt-2 flex gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-px size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
              {standInLine(f)}
            </p>
          )}
        </Card>
      ))}
    </div>
  );
}

/** Why the workspace calendar answered instead of the owner's outside assistant, in a few words. */
function standInLine(f: PaFacts): string {
  const name = firstName(f.user);
  const product = PA_KIND[f.user.pa_kind] ?? "outside assistant";
  if (/no .* connected/i.test(f.standIn ?? "")) return `No ${product} assistant connected. The workspace calendar answered for ${name}.`;
  if (/did not answer/i.test(f.standIn ?? "")) return `${name}’s ${product} assistant did not answer in time. The workspace calendar answered instead.`;
  return f.standIn ?? "";
}

function Answer({ answer }: { answer: PaFacts["answer"] }) {
  if (answer === "accepted")
    return (
      <span className="inline-flex items-center gap-1">
        <Check className="size-3.5 text-status-done" strokeWidth={2.25} aria-hidden />
        Accepted
      </span>
    );
  if (answer === "declined")
    return (
      <span className="inline-flex items-center gap-1">
        <X className="size-3.5 text-status-failed" strokeWidth={2.25} aria-hidden />
        Declined
      </span>
    );
  if (answer === "asked") return <span className="text-muted-foreground">Deciding</span>;
  return null;
}

function Card({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-lg border bg-background">
      <div className="p-3">{children}</div>
      {footer}
    </section>
  );
}
function Facts({ children }: { children: ReactNode }) {
  return <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-13">{children}</dl>;
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}
