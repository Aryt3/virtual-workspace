import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: ReactNode;
  /** One muted line under the title. */
  description?: ReactNode;
  /** Sits right after the title on the same line: a status badge, a count, an assignee. */
  meta?: ReactNode;
  /** Controls that act on the content below (filters, toggles, run controls), right-aligned. */
  children?: ReactNode;
  className?: string;
}

/** The title row at the top of a page's content. The page's one main action goes in the top bar (PageActions). */
export function PageHeader({ title, description, meta, children, className }: PageHeaderProps) {
  return (
    <header data-slot="page-header" className={cn("flex min-h-8 items-center gap-4", className)}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="type-page truncate">{title}</h1>
          {meta && <div className="flex shrink-0 items-center gap-2">{meta}</div>}
        </div>
        {/* A div, not a p: the description may be a skeleton while it loads. */}
        {description && <div className="type-small mt-0.5 text-muted-foreground">{description}</div>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}
