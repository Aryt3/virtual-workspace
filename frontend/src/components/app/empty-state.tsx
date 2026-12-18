import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: LucideIcon;
  /** One line. Say what is true, not what went wrong in the system. */
  title: string;
  /** At most one more sentence. */
  description?: ReactNode;
  /** The primary action, usually one Button. */
  action?: ReactNode;
  className?: string;
}

/** Centred icon, one line, the primary action. For empty lists, empty pages and "could not load". */
export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div data-slot="empty-state" className={cn("flex h-full min-h-48 flex-col items-center justify-center gap-3 p-6 text-center", className)}>
      <span className="flex size-10 items-center justify-center rounded-lg border bg-subtle text-muted-foreground">
        <Icon className="size-5" strokeWidth={1.5} aria-hidden />
      </span>
      <div className="max-w-sm space-y-1">
        <p className="type-title">{title}</p>
        {description && <div className="type-small text-muted-foreground">{description}</div>}
      </div>
      {action}
    </div>
  );
}
