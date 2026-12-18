import { BookOpenText } from "lucide-react";
import { useState } from "react";
import type { MemoryEntry } from "@/api/types";
import { Digits, formatAgo } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

const KIND: Record<string, string> = {
  meeting: "Meeting",
  meeting_failed: "Meeting not booked",
  channel: "Room",
  preference: "Preference",
  decision: "Decision",
  team: "Team",
};
const kindLabel = (k: string) => KIND[k] ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const SHOWN = 4;

/** "What the manager knows": the project manager's memory entries, newest first. */
export function ManagerMemory({ entries, loading, hasProject }: { entries: MemoryEntry[]; loading: boolean; hasProject: boolean }) {
  const [all, setAll] = useState(false);
  if (!hasProject) return null;
  const sorted = [...entries].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  return (
    <section aria-labelledby="memory-h" className="mt-3 rounded-lg border">
      <header className="flex h-9 items-center gap-2 border-b px-3">
        <BookOpenText className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <h3 id="memory-h" className="text-13 font-medium">
          What the manager knows
        </h3>
        {sorted.length > 0 && <span className="text-13 text-muted-foreground tabular-nums">{sorted.length}</span>}
      </header>
      {loading ? (
        <div className="flex flex-col gap-2 p-3" aria-busy>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : sorted.length === 0 ? (
        <p className="type-small p-3 text-muted-foreground">Nothing yet. The project manager notes here what it learns about the client and the team.</p>
      ) : (
        <ul className="divide-y">
          {shown.map((m) => (
            <li key={m.id} className="grid gap-1 px-3 py-2">
              <p className={all ? "type-small text-foreground-secondary" : "type-small line-clamp-3 text-foreground-secondary"}>{m.text}</p>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>{kindLabel(m.kind)}</span>
                <span aria-hidden>·</span>
                <time dateTime={m.created_at}>
                  <Digits>{formatAgo(m.created_at)}</Digits>
                </time>
              </p>
            </li>
          ))}
        </ul>
      )}
      {sorted.length > SHOWN && (
        <div className="border-t p-1">
          <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => setAll((v) => !v)}>
            {all ? "Show fewer" : `Show all ${sorted.length}`}
          </Button>
        </div>
      )}
    </section>
  );
}
