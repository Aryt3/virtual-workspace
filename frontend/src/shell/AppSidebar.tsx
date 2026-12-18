import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, LogOut, Search, Settings } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { activeAgents, keys, useActiveRuns, useInbox } from "@/api/hooks";
import { StatusDot, UserAvatar, statusInfo } from "@/components/app";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLiveStatus } from "@/live/useLive";
import { hasQuestion, needsViewer } from "@/lib/run-status";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { shortcut } from "@/lib/platform";
import { useCurrentProject, useMe, useSession } from "@/session";
import { isActive, NAV_ME, NAV_PROJECT, type NavItem } from "./nav";

// 20px icons at 1.5 stroke in the sidebar (16px everywhere else).
const ITEM = "[&>svg]:size-5 [&>svg]:stroke-[1.5] group-data-[collapsible=icon]:p-1.5!";

export function AppSidebar({ onSearch }: { onSearch: () => void }) {
  const me = useMe();
  const { setOpenMobile } = useSidebar();
  const { pathname } = useLocation();
  const { project } = useCurrentProject();
  const inbox = useInbox(me.id);
  const runs = useActiveRuns();
  const tasks = useQuery({ queryKey: keys.tasks(project?.id ?? ""), queryFn: () => api.tasks(project!.id), enabled: !!project });

  const pending = inbox.data ?? [];
  const active = (runs.data ?? []).filter((r) => !project || !r.project_id || r.project_id === project.id);
  // The badge on Agents counts active agents, like Home's header; the list below it shows the runs.
  const agentCount = active.reduce((sum, r) => sum + activeAgents(r), 0);
  // Mine first, then the rest of the team's; five at most.
  const shown = [...active].sort((a, b) => Number(b.user_id === me.id) - Number(a.user_id === me.id)).slice(0, 5);
  const title = (taskId: string) => tasks.data?.find((t) => t.id === taskId)?.title;
  const runTitles = shown.map((r) => title(r.task_id));

  const item = (n: NavItem, badge?: { count: number; attention?: boolean }) => (
    <SidebarMenuItem key={n.to}>
      <SidebarMenuButton asChild isActive={isActive(n, pathname)} tooltip={n.label} className={ITEM}>
        <Link to={n.to} aria-current={pathname === n.to ? "page" : undefined} onClick={() => setOpenMobile(false)}>
          <n.icon />
          <span>{n.label}</span>
        </Link>
      </SidebarMenuButton>
      {badge && badge.count > 0 && (
        <>
          <SidebarMenuBadge
            className={cn(
              "type-meta tabular-nums",
              badge.attention ? "rounded-md bg-status-attention-subtle text-status-attention-text ring-1 ring-status-attention-border ring-inset" : "text-muted-foreground",
            )}
          >
            {badge.count}
          </SidebarMenuBadge>
          {badge.attention && (
            // On the icon rail the count is hidden; an amber dot on the icon keeps "something needs you" visible.
            <span className="pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full bg-status-attention ring-2 ring-sidebar group-data-[collapsible=icon]:block" aria-hidden />
          )}
        </>
      )}
    </SidebarMenuItem>
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <ProjectSwitcher />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => { setOpenMobile(false); onSearch(); }} tooltip={`Search (${shortcut("K")})`} className={cn(ITEM, "text-muted-foreground")}>
              <Search />
              <span className="flex-1">Search</span>
              <kbd className="type-meta rounded border bg-background px-1 text-muted-foreground">{shortcut("K")}</kbd>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent className="group-data-[collapsible=icon]:overflow-y-auto">
        <SidebarGroup>
          <SidebarGroupLabel>Me</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{NAV_ME.map((n) => item(n, n.to === "/inbox" ? { count: pending.length, attention: true } : undefined))}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Project</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>{NAV_PROJECT.map((n) => item(n, n.to === "/agents" ? { count: agentCount } : undefined))}</SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {shown.length > 0 && (
          <SidebarGroup className="group-data-[collapsible=icon]:hidden">
            <SidebarGroupLabel>Running now</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {shown.map((r) => {
                  const mine = needsViewer(r, pending);
                  const status = mine || hasQuestion(r) ? "waiting" : r.status;
                  const label = mine ? "Needs you" : statusInfo(status).label;
                  const name = title(r.task_id) ?? "Task";
                  // When similar titles would truncate identically, preserve the distinguishing suffix.
                  const similar = name.length > 24 && runTitles.some((other) => other !== name && other?.startsWith(name.slice(0, 20)));
                  const active = pathname === `/tasks/${r.task_id}`;
                  return (
                    <SidebarMenuItem key={r.id}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <SidebarMenuButton asChild isActive={active} className={cn(
                            "h-7 gap-2 px-2 text-13",
                            mine && "bg-status-attention-subtle font-medium text-status-attention-text hover:bg-status-attention-border/50",
                          )}>
                            <Link to={`/tasks/${r.task_id}`} aria-label={`${name}, ${label}`} aria-current={active ? "page" : undefined} onClick={() => setOpenMobile(false)}>
                              <StatusDot status={status} label={label} pulse={false} className={mine ? "needs-you-marker rounded-full" : undefined} />
                              {tasks.isLoading ? <Skeleton className="h-3 w-36" /> : (
                                <span className="flex min-w-0 flex-1">
                                  <span className="min-w-0 truncate">{similar ? name.slice(0, -11) : name}</span>
                                  {similar && <span className="shrink-0 whitespace-pre">{name.slice(-11)}</span>}
                                </span>
                              )}
                            </Link>
                          </SidebarMenuButton>
                        </TooltipTrigger>
                        <TooltipContent side="right" className="max-w-72 wrap-anywhere">{name} · {label}</TooltipContent>
                      </Tooltip>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
            <UserMenu />
            <LiveDot />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function ProjectSwitcher() {
  const { project, projects, select, loading } = useCurrentProject();
  const mark = (project?.client || project?.name || "V").trim()[0]?.toUpperCase();
  // Until the projects have loaded there is nothing true to say: no "No project yet" flashing by.
  if (loading)
    return (
      <div className="flex h-10 items-center gap-2.5 px-0 group-data-[collapsible=icon]:justify-center" aria-busy aria-label="Loading projects">
        <Skeleton className="size-8 shrink-0 rounded-md" />
        <div className="grid flex-1 gap-1.5 group-data-[collapsible=icon]:hidden">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3.5 w-32" />
        </div>
      </div>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" className="h-10 gap-2.5 group-data-[collapsible=icon]:p-0!" tooltip={project ? `${project.client || "Internal"} / ${project.name}` : "No project"}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-sm font-medium text-primary-foreground">{mark}</span>
          <span className="grid min-w-0 flex-1 text-left leading-tight">
            <span className="truncate text-xs text-muted-foreground">{project ? project.client || "Internal" : "Virtual Workspace"}</span>
            <span className="truncate text-sm font-medium text-foreground">{project?.name ?? "No project yet"}</span>
          </span>
          <ChevronsUpDown className="size-4 text-muted-foreground" strokeWidth={1.5} />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-60">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Projects</DropdownMenuLabel>
        {projects.length === 0 && <DropdownMenuItem disabled>No project yet</DropdownMenuItem>}
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => select(p.id)}>
            <span className="grid min-w-0 flex-1 leading-tight">
              <span className="truncate">{p.name}</span>
              <span className="truncate text-xs text-muted-foreground">{p.client || "Internal"}</span>
            </span>
            {p.id === project?.id && <Check className="text-brand" strokeWidth={1.5} />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const me = useMe();
  const { signOut } = useSession();
  const { setOpenMobile } = useSidebar();
  const nav = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton className="h-9 min-w-0 flex-1 gap-2.5 group-data-[collapsible=icon]:p-1!" tooltip={me.name}>
          <UserAvatar user={me} size={24} />
          <span className="truncate font-medium text-foreground">{me.name}</span>
          <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" strokeWidth={1.5} />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuLabel className="grid leading-tight font-normal">
          <span className="truncate font-medium">{me.name}</span>
          <span className="truncate text-xs text-muted-foreground">{me.username ? `@${me.username}` : me.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { setOpenMobile(false); nav("/settings"); }}>
          <Settings strokeWidth={1.5} />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={signOut}>
          <LogOut strokeWidth={1.5} />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LiveDot() {
  const live = useLiveStatus();
  const label = live === "live" ? "Live" : live === "connecting" ? "Connecting…" : "Offline. Reconnecting…";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="status" aria-label={label} className="flex size-6 shrink-0 items-center justify-center">
          <span
            className={cn(
              "size-2 rounded-full",
              live === "live" ? "bg-status-done" : live === "connecting" ? "bg-status-pending" : "bg-transparent ring-[1.5px] ring-status-failed ring-inset",
            )}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
