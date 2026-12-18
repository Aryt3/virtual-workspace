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

/** Reading transcripts and rooms is workspace-wide. Posting in a room is limited to members. */
export function WhoKnowsWhat({ meeting, people, room = false, known, askedMe }: { meeting?: Meeting; people: User[]; room?: boolean; known?: PaFacts[]; askedMe?: string }) {
  const facts: PaFacts[] = meeting ? paFacts(meeting, people) : (known ?? people.map((user) => ({ user, shared: null, days: [], standIn: null, answer: null })));
  const total = facts.reduce((n, f) => n + (f.shared ?? 0), 0);
  const days = [...new Set(facts.flatMap((f) => f.days))];
  const answered = facts.filter((f) => f.shared !== null).length;
  return (
    <div className="grid grid-cols-1 content-start gap-3 wrap-anywhere">
      <div className="space-y-2">
        <h2 className="type-section">Who knows what</h2>
        <p className="type-small text-foreground-secondary">
          {room
            ? "Anyone signed in to the workspace can read room messages, including individual free times and preferences. Only members can post."
            : "Each PA replies to the manager. Anyone signed in to the workspace can read the transcript, including each person’s free times."}
        </p>
        <p className="type-small flex items-start gap-2 text-foreground-secondary">
          <Lock className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
          Availability excludes calendar event titles, attendees and locations.
        </p>
      </div>

      <Card>
        <div className="flex items-center gap-2.5">
          <ManagerMark size={24} />
          <div className="min-w-0 flex-1">
            <p className="type-title">Manager</p>
            <p className="text-xs text-muted-foreground">No calendar access</p>
          </div>
          <CalendarOff className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        </div>
        <Facts>
          <Fact label="Knows">
            {answered > 0 ? `${freeTime(total, days)} from ${plural(answered, "PA")}${room ? " and room messages" : ""}` : room ? "Room messages" : <span className="text-muted-foreground">Awaiting availability</span>}
          </Fact>
        </Facts>
      </Card>

      {facts.map((f) => (
        <Card key={f.user.id}>
          <div className="flex items-center gap-2.5">
            <UserAvatar user={f.user} size={24} pa />
            <div className="min-w-0 flex-1">
              <p className="type-title">{f.user.name}’s PA</p>
              <p className="truncate text-xs text-muted-foreground">{PA_KIND[f.user.pa_kind] ?? f.user.pa_kind}</p>
            </div>
          </div>
          <Facts>
            <Fact label="Shared">
              {f.shared === null ? <span className="text-muted-foreground">No availability recorded</span> : freeTime(f.shared, f.days)}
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

function Card({ children }: { children: ReactNode }) {
  return <section className="rounded-lg border bg-background p-3">{children}</section>;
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
