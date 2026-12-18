import { Bell, Bot, Clock, KeyRound, UserRound, type LucideIcon } from "lucide-react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { PageHeader } from "@/components/app";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { AccountSection } from "./Account";
import { AssistantSection } from "./Assistant";
import { NotificationsSection } from "./Notifications";
import { ProfileSection } from "./Profile";
import { WorkingHoursSection } from "./WorkingHours";

const SECTIONS: { path: string; label: string; icon: LucideIcon }[] = [
  { path: "profile", label: "Profile", icon: UserRound },
  { path: "hours", label: "Working hours", icon: Clock },
  { path: "assistant", label: "Personal assistant", icon: Bot },
  { path: "notifications", label: "Notifications", icon: Bell },
  { path: "account", label: "Account", icon: KeyRound },
];

/** /settings/*: my own settings, one section per page behind a left sub-navigation. */
export function SettingsPage() {
  const me = useMe();
  return (
    <div className="flex w-full max-w-[960px] flex-col gap-6 p-6">
      <PageHeader title="Settings" />
      <div className="flex items-start gap-10">
        <nav aria-label="Settings" className="sticky top-6 grid w-48 shrink-0 gap-0.5">
          {SECTIONS.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={`/settings/${path}`}
              className={({ isActive }) =>
                cn(
                  "flex h-8 items-center gap-2 rounded-md px-2 text-13 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  isActive ? "bg-accent font-medium text-foreground" : "text-foreground-secondary hover:bg-accent/60 hover:text-foreground",
                )
              }
            >
              <Icon className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              {label}
            </NavLink>
          ))}
        </nav>
        {/* Keyed by user so every form starts from the signed-in person's own values. */}
        <div key={me.id} className="min-w-0 max-w-[640px] flex-1 pb-12">
          <Routes>
            <Route index element={<Navigate to="/settings/profile" replace />} />
            <Route path="profile" element={<ProfileSection />} />
            <Route path="hours" element={<WorkingHoursSection />} />
            <Route path="assistant" element={<AssistantSection />} />
            <Route path="notifications" element={<NotificationsSection />} />
            <Route path="account" element={<AccountSection />} />
            <Route path="*" element={<Navigate to="/settings/profile" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}
