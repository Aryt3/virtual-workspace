import { useQuery } from "@tanstack/react-query";
import { Bot, LogOut, Settings, SquareKanban } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { useCurrentProject, useSession } from "@/session";
import { NAV_ALL } from "./nav";

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  onAskPa(): void;
}

/** ⌘K: go to a section, find a task in the current project, or run a global action. */
export function CommandPalette({ open, onOpenChange, onAskPa }: Props) {
  const nav = useNavigate();
  const { signOut } = useSession();
  const { project } = useCurrentProject();
  const tasks = useQuery({ queryKey: keys.tasks(project?.id ?? ""), queryFn: () => api.tasks(project!.id), enabled: !!project });
  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Go to a page or find a task">
      <CommandInput placeholder="Search tasks or jump to…" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {NAV_ALL.map((n) => (
            <CommandItem key={n.to} value={`go ${n.label}`} onSelect={run(() => nav(n.to))}>
              <n.icon strokeWidth={1.5} />
              {n.label}
            </CommandItem>
          ))}
          <CommandItem value="go settings" onSelect={run(() => nav("/settings"))}>
            <Settings strokeWidth={1.5} />
            Settings
          </CommandItem>
        </CommandGroup>
        {(tasks.data?.length ?? 0) > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Tasks">
              {tasks.data!.map((t) => (
                <CommandItem key={t.id} value={`${t.title} ${t.id}`} onSelect={run(() => nav(`/tasks/${t.id}`))}>
                  <SquareKanban strokeWidth={1.5} />
                  <span className="truncate">{t.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{t.status.replace("_", " ")}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        <CommandSeparator />
        <CommandGroup heading="Actions">
          <CommandItem value="ask pa assistant" onSelect={run(onAskPa)}>
            <Bot strokeWidth={1.5} />
            Ask PA
          </CommandItem>
          <CommandItem value="sign out" onSelect={run(signOut)}>
            <LogOut strokeWidth={1.5} />
            Sign out
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
