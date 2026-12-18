import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import type { UserPatch } from "@/api/types";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMe, useSession } from "@/session";

/** One settings page: a title, a line on what it is for, then its groups. */
export function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-6">
      <header className="grid gap-1">
        <h2 className="type-section">{title}</h2>
        {description && <p className="type-small text-muted-foreground">{description}</p>}
      </header>
      {children}
    </section>
  );
}

/** A bordered group inside a section, with an optional footer row for its Save button. */
export function Group({ title, description, footer, children, className }: { title?: string; description?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className="rounded-lg border">
      <div className={cn("grid gap-4 p-4", className)}>
        {(title || description) && (
          <div className="grid gap-0.5">
            {title && <h3 className="type-title">{title}</h3>}
            {description && <p className="type-small text-muted-foreground">{description}</p>}
          </div>
        )}
        {children}
      </div>
      {footer && <div className="flex min-h-12 items-center justify-end gap-3 border-t bg-subtle px-4 py-2">{footer}</div>}
    </div>
  );
}

export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor?: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-13 font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        hint && <p className="text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

/** A read-only fact: label on the left, value on the right. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-5 items-baseline justify-between gap-4 text-13">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

/** Save a change to my own profile; the session, the people list and the time zone follow. */
export function useSaveProfile(saved = "Saved") {
  const me = useMe();
  const { setMe } = useSession();
  return useMutation({
    mutationFn: (patch: UserPatch) => api.patchUser(me.id, patch),
    onSuccess: (user) => {
      setMe(user);
      toast.success(saved);
    },
    onError: (err) => toast.error((err as Error).message),
  });
}

export function SaveButton({ pending, disabled, children = "Save" }: { pending: boolean; disabled?: boolean; children?: ReactNode }) {
  return <Button disabled={disabled || pending}>{pending ? "Saving…" : children}</Button>;
}

/** "Are you sure" for anything that costs money, cuts access or cannot be undone. */
export function Confirm({
  open,
  onOpenChange,
  title,
  description,
  action,
  destructive,
  onConfirm,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description: ReactNode;
  action: string;
  destructive?: boolean;
  onConfirm(): void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? "destructive" : "default"} onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
