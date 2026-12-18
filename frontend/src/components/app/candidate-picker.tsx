import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { api } from "@/api/client";
import type { ID, User } from "@/api/types";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { UserAvatar } from "./user-avatar";

interface CandidatePickerProps {
  /** The task the person is picked for: its backend ranking (skills, then load) orders the list. */
  taskId?: ID;
  /** Shown until the ranking arrives, or when it cannot be had. */
  people: User[];
  /** With these, the list is ranked by matching skills here while the backend's ranking loads. */
  requiredExpertise?: string[];
  /** Set false while the list is closed, so the ranking is only asked for when someone looks. */
  enabled?: boolean;
  placeholder: string;
  /** The first row, which leaves the choice to the backend. */
  auto: { label: string; hint: string };
  /** Somebody who must not be offered (the person delegating). */
  excludeId?: ID;
  /** Marks this person's row "(you)". */
  meId?: ID;
  disabled?: boolean;
  /** `null` is the auto row. */
  onPick(userId: ID | null): void;
}

/**
 * Pick one person for a task: the auto row, then people in ranked order with why they rank there, and
 * whoever already passed the task on greyed out. Offering a task on the board and delegating a decision both
 * use it. It is the inside of a popover; the caller owns the popover and its trigger.
 */
export function CandidatePicker({ taskId, people, requiredExpertise, enabled = true, placeholder, auto, excludeId, meId, disabled = false, onPick }: CandidatePickerProps) {
  const candidates = useQuery({
    queryKey: ["candidates", taskId],
    queryFn: () => api.candidates(taskId!),
    enabled: enabled && !!taskId,
    staleTime: 0,
    retry: false,
  });
  const ranked = (
    candidates.data
      ? candidates.data.map((c) => ({ user: c.user, overlap: c.overlap, load: c.open_tasks as number | null, delegated: c.delegated }))
      : people
          .map((user) => ({ user, overlap: requiredExpertise ? user.expertise.filter((x) => requiredExpertise.includes(x)).length : 0, load: null as number | null, delegated: false }))
          .sort((a, b) => b.overlap - a.overlap)
  ).filter((p) => p.user.id !== excludeId);

  return (
    <Command>
      <CommandInput placeholder={placeholder} />
      <CommandList>
        <CommandEmpty>Nobody by that name.</CommandEmpty>
        <CommandGroup>
          <CommandItem value={`auto ${auto.label}`} disabled={disabled} onSelect={() => onPick(null)}>
            <span className="flex size-5 items-center justify-center rounded-full bg-brand-subtle text-brand">
              <Sparkles className="size-3 text-brand!" strokeWidth={1.5} />
            </span>
            <span className="flex-1">{auto.label}</span>
            <span className="text-xs text-muted-foreground">{auto.hint}</span>
          </CommandItem>
        </CommandGroup>
        <CommandGroup heading="People">
          {ranked.map(({ user, overlap, load, delegated }) => (
            <CommandItem key={user.id} value={`${user.name} ${user.expertise.join(" ")}`} disabled={disabled || delegated} onSelect={() => onPick(user.id)}>
              <UserAvatar user={user} size={20} />
              <span className="min-w-0 flex-1 truncate">{user.id === meId ? `${user.name} (you)` : user.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {delegated
                  ? "Passed it on"
                  : [overlap > 0 ? `${overlap} matching` : null, load !== null ? `${load} open` : null].filter(Boolean).join(" · ") || user.expertise.slice(0, 2).join(", ")}
              </span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
