import { Bell, Bot, Clock, KeyRound, UserRound, type LucideIcon } from "lucide-react";

/** The settings pages, in order. The settings sub-navigation and the command palette both list them. */
export const SETTINGS_SECTIONS: { path: string; label: string; icon: LucideIcon }[] = [
  { path: "profile", label: "Profile", icon: UserRound },
  { path: "hours", label: "Working hours", icon: Clock },
  { path: "assistant", label: "Personal assistant", icon: Bot },
  { path: "notifications", label: "Notifications", icon: Bell },
  { path: "account", label: "Account", icon: KeyRound },
];
