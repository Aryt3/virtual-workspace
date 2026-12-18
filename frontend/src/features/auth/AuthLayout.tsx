import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The signed-out frame: product name, one centred column. `wide` is for the first-run setup, which has to fit a laptop screen without scrolling. */
export function AuthLayout({ title, description, children, footer, wide }: { title: string; description?: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("flex min-h-svh flex-col items-center bg-subtle px-4", wide ? "py-12" : "py-16")}>
      <div className="mb-8 flex items-center gap-2">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-xs font-medium text-primary-foreground">V</span>
        <span className="text-sm font-medium">Virtual Workspace</span>
      </div>
      <div className={cn("w-full rounded-xl border bg-background p-6", wide ? "max-w-[560px]" : "max-w-[400px]")}>
        <h1 className="type-page">{title}</h1>
        {description && <p className="type-small mt-1 text-muted-foreground">{description}</p>}
        <div className="mt-6">{children}</div>
      </div>
      {footer && <div className="type-small mt-4 text-muted-foreground">{footer}</div>}
    </div>
  );
}

/** A labelled field. An `error` takes the hint's place, in the product's own style: no browser bubbles. */
export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor?: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-13 font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" id={htmlFor && `${htmlFor}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        hint && <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}
