import { Check } from "lucide-react";
import { firstName } from "@/api/hooks";
import type { ID, User } from "@/api/types";
import { UserAvatar } from "@/components/app";
import { cn } from "@/lib/utils";

/** Pick several people by their avatars. */
export function PeoplePicker({ users, value, onChange, meId, ...rest }: { users: User[]; value: ID[]; onChange(next: ID[]): void; meId?: ID; "aria-label"?: string }) {
  return (
    <div role="group" aria-label={rest["aria-label"]} className="flex flex-wrap gap-1.5">
      {users.map((u) => {
        const on = value.includes(u.id);
        return (
          <button
            key={u.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            title={u.name}
            onClick={() => onChange(on ? value.filter((id) => id !== u.id) : [...value, u.id])}
            className={cn(
              "inline-flex h-8 items-center gap-2 rounded-md border pr-2.5 pl-1.5 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
              on ? "border-brand bg-brand-subtle/50" : "text-foreground-secondary hover:border-border-strong",
            )}
          >
            <UserAvatar user={u} size={20} />
            {firstName(u)}
            {u.id === meId && <span className="text-xs text-muted-foreground">you</span>}
            {on && <Check className="size-3.5 text-brand" strokeWidth={2} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
