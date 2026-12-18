import { useQuery } from "@tanstack/react-query";
import { Bot, CalendarPlus, LogOut, MessagesSquare, Plus, Settings, SquareKanban, Video } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { keys, useUsers } from "@/api/hooks";
import { UserAvatar } from "@/components/app";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { SETTINGS_SECTIONS } from "@/features/settings/sections";
import { shortcut } from "@/lib/platform";
import { useCurrentProject, useMe, useSession } from "@/session";
import { NAV_ALL } from "./nav";

/**
 * Plain matching instead of cmdk's fuzzy scoring, which found "orders" in half the task list: every word typed
 * must be in the item's keywords. The first keyword is the item's name; a name that starts with the query ranks first.
 */
function matches(_value: string, search: string, keywords?: string[]): number {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (keywords ?? []).join(" ").toLowerCase();
  if (!words.every((w) => text.includes(w))) return 0;
  return text.startsWith(words[0] ?? "") ? 1 : 0.5;
}

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  onAskPa(): void;
  onRequestMeeting(): void;
  onNewRoom(): void;
}

/**
 * The command palette: go to any page, find a task, a meeting, a room or a person, or run a global action.
 * It hangs from a fixed point near the top of the window, so the input stays put while the results change.
 */
export function CommandPalette({ open, onOpenChange, onAskPa, onRequestMeeting, onNewRoom }: Props) {
  const nav = useNavigate();
  const me = useMe();
  const { signOut } = useSession();
  const { project } = useCurrentProject();
  const pid = project?.id;
  // Same keys as the pages use, so the palette reads their caches and only fetches what is missing, once opened.
  const tasks = useQuery({ queryKey: keys.tasks(pid ?? ""), queryFn: () => api.tasks(pid!), enabled: open && !!pid });
  const meetings = useQuery({ queryKey: keys.meetings(pid), queryFn: () => api.meetings(pid), enabled: open });
  const channels = useQuery({ queryKey: keys.channels(me.id), queryFn: () => api.channels({ user_id: me.id }), enabled: open });
  const people = useUsers().data ?? [];
  const rooms = (channels.data ?? []).filter((c) => !c.meeting_id);
  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Go to a page, find a task, a meeting or a person, or run an action" className="top-[12vh] translate-y-0 sm:max-w-xl" filter={matches}>
      <CommandInput placeholder="Search tasks, meetings and people, or jump to…" />
      <CommandList className="max-h-[min(60vh,28rem)]">
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Go to">
          {NAV_ALL.map((n) => (
            <CommandItem key={n.to} value={`go:${n.to}`} keywords={["go to", n.label]} onSelect={run(() => nav(n.to))}>
              <n.icon strokeWidth={1.5} />
              {n.label}
            </CommandItem>
          ))}
          {SETTINGS_SECTIONS.map((s) => (
            <CommandItem key={s.path} value={`settings:${s.path}`} keywords={["go to settings", s.label]} onSelect={run(() => nav(`/settings/${s.path}`))}>
              <Settings strokeWidth={1.5} />
              Settings
              <span className="text-muted-foreground">/ {s.label}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Actions">
          <CommandItem value="action:meeting" keywords={["request a meeting", "schedule"]} onSelect={run(onRequestMeeting)}>
            <CalendarPlus strokeWidth={1.5} />
            Request a meeting
          </CommandItem>
          <CommandItem value="action:room" keywords={["new room", "open a room"]} onSelect={run(onNewRoom)}>
            <Plus strokeWidth={1.5} />
            New room
          </CommandItem>
          <CommandItem value="action:pa" keywords={["ask pa", "assistant"]} onSelect={run(onAskPa)}>
            <Bot strokeWidth={1.5} />
            Ask PA
            <kbd className="type-meta ml-auto text-muted-foreground">{shortcut("J")}</kbd>
          </CommandItem>
          <CommandItem value="action:signout" keywords={["sign out", "log out"]} onSelect={run(signOut)}>
            <LogOut strokeWidth={1.5} />
            Sign out
          </CommandItem>
        </CommandGroup>
        {(tasks.data?.length ?? 0) > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Tasks">
              {tasks.data!.map((t) => (
                <CommandItem key={t.id} value={`task:${t.id}`} keywords={[t.title, "task", t.status.replace("_", " ")]} onSelect={run(() => nav(`/tasks/${t.id}`))}>
                  <SquareKanban strokeWidth={1.5} />
                  <span className="truncate">{t.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{t.status.replace("_", " ")}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {(meetings.data?.length ?? 0) + rooms.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Meetings and rooms">
              {(meetings.data ?? []).map((m) => (
                <CommandItem key={m.id} value={`meeting:${m.id}`} keywords={[m.title, "meeting", m.status]} onSelect={run(() => nav(`/meetings?meeting=${m.id}`))}>
                  <Video strokeWidth={1.5} />
                  <span className="truncate">{m.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">{m.status}</span>
                </CommandItem>
              ))}
              {rooms.map((c) => (
                <CommandItem key={c.id} value={`room:${c.id}`} keywords={[c.title, "room"]} onSelect={run(() => nav(`/meetings?room=${c.id}`))}>
                  <MessagesSquare strokeWidth={1.5} />
                  <span className="truncate">{c.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">room</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {people.length > 0 && (
          <>
            <CommandSeparator />
            {/* There is no page per person: a person leads to the team table. */}
            <CommandGroup heading="People">
              {people.map((u) => (
                <CommandItem key={u.id} value={`person:${u.id}`} keywords={[u.name, ...u.expertise]} onSelect={run(() => nav("/team"))}>
                  <UserAvatar user={u} size={20} />
                  <span className="truncate">{u.name}</span>
                  <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">{u.expertise.slice(0, 2).join(", ")}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
