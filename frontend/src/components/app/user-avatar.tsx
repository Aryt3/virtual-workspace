import { Bot } from "lucide-react";
import type { User } from "@/api/types";
import { firstName } from "@/api/hooks";
import { cn } from "@/lib/utils";

type Person = Pick<User, "id" | "name">;

const HUES = [212, 168, 28, 280, 340, 96, 192, 252];

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

/** A stable hue per user id, so a person has the same colour on every screen. */
export function userHue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

interface UserAvatarProps {
  /** null or undefined draws the dashed "nobody" circle (an unassigned task). */
  user: Person | null | undefined;
  /** Diameter in px: 20 in cards and rows, 24 in lists, 28 to 32 in headers. */
  size?: number;
  /** This is the person's PA speaking, not the person: adds the small bot badge. */
  pa?: boolean;
  /** One initial instead of two: for avatars that overlap in a stack, where two letters at 20px are not legible. */
  compact?: boolean;
  className?: string;
}

/** A person, or with `pa` their personal assistant. Initials on the user's own hue. */
export function UserAvatar({ user, size = 24, pa = false, compact = false, className }: UserAvatarProps) {
  if (!user) {
    return (
      <span
        data-slot="user-avatar"
        role="img"
        aria-label="Unassigned"
        title="Unassigned"
        className={cn("inline-block shrink-0 rounded-full border border-dashed border-border-strong", className)}
        style={{ width: size, height: size }}
      />
    );
  }
  const hue = userHue(user.id);
  const label = pa ? `${user.name}'s PA` : user.name;
  const badge = Math.max(10, Math.round(size * 0.5));
  return (
    <span
      data-slot="user-avatar"
      role="img"
      aria-label={label}
      title={label}
      className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full font-medium select-none", className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * (compact ? 0.5 : 0.4))),
        lineHeight: 1,
        background: `hsl(${hue} 70% 93%)`,
        color: `hsl(${hue} 55% 28%)`,
      }}
    >
      {compact ? initials(user.name).slice(0, 1) : initials(user.name)}
      {pa && (
        <span
          className="absolute -right-1 -bottom-1 flex items-center justify-center rounded-full border border-border bg-background text-foreground-secondary"
          style={{ width: badge, height: badge }}
          aria-hidden
        >
          <Bot style={{ width: badge - 4, height: badge - 4 }} strokeWidth={1.75} />
        </span>
      )}
    </span>
  );
}

/**
 * Avatar plus name on one line. With `pa`: "Mara's PA" and a muted "for Mara", the way a PA appears in
 * rooms and transcripts.
 */
export function UserLabel({ user, size = 20, pa = false, className }: UserAvatarProps) {
  return (
    <span data-slot="user-label" className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <UserAvatar user={user} size={size} pa={pa} />
      <span className="truncate text-13 font-medium">{user ? (pa ? `${firstName(user)}'s PA` : user.name) : "Unassigned"}</span>
      {pa && user && <span className="shrink-0 text-xs text-muted-foreground">for {firstName(user)}</span>}
    </span>
  );
}

/** Overlapping avatars for participants; anything past `max` becomes "+N". Below 28px they show one initial each. */
export function UserAvatarGroup({ users, size = 24, max = 4, className }: { users: (Person | null | undefined)[]; size?: number; max?: number; className?: string }) {
  const known = users.filter((u): u is Person => !!u);
  const shown = known.slice(0, max);
  const rest = known.length - shown.length;
  return (
    <span data-slot="user-avatar-group" className={cn("inline-flex items-center", className)}>
      {shown.map((u, i) => (
        <UserAvatar key={u.id} user={u} size={size} compact={size < 28} className={cn("ring-2 ring-background", i > 0 && "-ml-1")} />
      ))}
      {rest > 0 && (
        <span
          className="-ml-1 inline-flex items-center justify-center rounded-full bg-muted type-meta text-muted-foreground ring-2 ring-background"
          style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)) }}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
