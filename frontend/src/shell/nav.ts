import { Bot, Calendar, House, Inbox, SquareKanban, Users, Video, type LucideIcon } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Other path prefixes that belong to this section (the task view belongs to Board). */
  also?: string[];
}

export const NAV_ME: NavItem[] = [
  { to: "/", label: "Home", icon: House },
  { to: "/inbox", label: "Inbox", icon: Inbox },
  { to: "/calendar", label: "Calendar", icon: Calendar },
];

export const NAV_PROJECT: NavItem[] = [
  { to: "/board", label: "Board", icon: SquareKanban, also: ["/tasks"] },
  { to: "/agents", label: "Agents", icon: Bot },
  { to: "/meetings", label: "Meetings", icon: Video },
  { to: "/team", label: "Team", icon: Users },
];

export const NAV_ALL = [...NAV_ME, ...NAV_PROJECT];

export function isActive(item: NavItem, pathname: string): boolean {
  if (item.to === "/") return pathname === "/";
  return [item.to, ...(item.also ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The section a path belongs to, for the default breadcrumb. */
export function sectionLabel(pathname: string): string {
  if (pathname.startsWith("/settings")) return "Settings";
  if (pathname.startsWith("/dev/kit")) return "Kit";
  return NAV_ALL.find((n) => isActive(n, pathname))?.label ?? "";
}
