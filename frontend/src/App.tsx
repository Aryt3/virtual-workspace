import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentsPage } from "@/features/agents";
import { SetupPage } from "@/features/auth/Setup";
import { SignInPage } from "@/features/auth/SignIn";
import { SignUpPage } from "@/features/auth/SignUp";
import { BoardPage } from "@/features/board";
import { CalendarPage } from "@/features/calendar";
import { KitPage } from "@/features/dev";
import { HomePage } from "@/features/home";
import { InboxPage } from "@/features/inbox";
import { MeetingsPage } from "@/features/meetings";
import { SettingsPage } from "@/features/settings";
import { SharedTaskPage } from "@/features/shared";
import { TaskPage } from "@/features/task";
import { TeamPage } from "@/features/team";
import { setTimeZone } from "@/lib/time";
import { ProjectProvider, SessionProvider, useSession } from "@/session";
import { AppShell } from "@/shell/AppShell";

/*
 * Routes. One page component per feature folder; the shell wraps everything behind sign-in.
 *   /shared/:token   read-only task view, no login, no shell
 *   /sign-in, /sign-up, then first-run setup
 *   everything else  inside the shell
 */
export function App() {
  return (
    <Routes>
      <Route path="/shared/:token" element={<SharedTaskPage />} />
      <Route
        path="*"
        element={
          <SessionProvider>
            <Gate />
          </SessionProvider>
        }
      />
    </Routes>
  );
}

function Gate() {
  const { me, loading, needsSetup } = useSession();
  const location = useLocation();
  // Before any page renders, so every time on screen is in the user's zone.
  setTimeZone(me?.timezone);

  if (loading) return <Boot />;
  if (!me)
    return (
      <Routes>
        <Route path="/sign-in" element={<SignInPage />} />
        <Route path="/sign-up" element={<SignUpPage />} />
        <Route path="*" element={<Navigate to="/sign-in" replace state={{ from: location.pathname + location.search }} />} />
      </Routes>
    );
  if (needsSetup) return <SetupPage />;

  const from = (location.state as { from?: string } | null)?.from;
  return (
    <ProjectProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="inbox/:decisionId?" element={<InboxPage />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="board" element={<BoardPage />} />
          <Route path="tasks/:taskId" element={<TaskPage />} />
          <Route path="tasks/:taskId/runs/:runId" element={<TaskPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="meetings" element={<MeetingsPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="settings/*" element={<SettingsPage />} />
          <Route path="dev/kit" element={<KitPage />} />
          {/* Signed in while on a signed-out page: go back to where the user was heading. */}
          <Route path="sign-in" element={<Navigate to={from && !from.startsWith("/sign-") ? from : "/"} replace />} />
          <Route path="sign-up" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </ProjectProvider>
  );
}

function Boot() {
  return (
    <div className="flex h-svh" aria-busy aria-label="Loading">
      <div className="w-60 shrink-0 border-r bg-subtle p-2">
        <Skeleton className="h-10 w-full" />
      </div>
      <div className="flex-1 p-6">
        <Skeleton className="h-7 w-64" />
      </div>
    </div>
  );
}
