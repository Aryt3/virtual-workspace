import { Navigate, NavLink, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { Sidebar } from "./components/Sidebar";
import { useLiveStatus } from "./live/useLive";
import { mockEnabled } from "./mock";
import { BoardPage } from "./pages/Board";
import { MeetingsPage } from "./pages/Meetings";
import { SettingsPage } from "./pages/Settings";
import { SharedTaskPage } from "./pages/SharedTask";
import { TaskPage } from "./pages/TaskView";
import { WhoAreYou } from "./pages/WhoAreYou";
import { ProjectProvider, SessionProvider, useCurrentProject, useSession } from "./session";

export function App() {
  return (
    <Routes>
      <Route path="/shared/:token" element={<SharedTaskPage />} />
      <Route
        path="*"
        element={
          <SessionProvider>
            <Authed />
          </SessionProvider>
        }
      />
    </Routes>
  );
}

function Authed() {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <div className="boot">Connecting…</div>;
  if (loc.pathname === "/who") return <WhoAreYou />;
  if (!me) return <Navigate to="/who" replace />;
  return (
    <ProjectProvider>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<BoardPage />} />
          <Route path="tasks/:taskId" element={<TaskPage />} />
          <Route path="meetings" element={<MeetingsPage />} />
          <Route path="team" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </ProjectProvider>
  );
}

function Shell() {
  return (
    <div className="shell">
      <Sidebar />
      <div className="main">
        <TopBar />
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function TopBar() {
  const { project, projects, select, missing } = useCurrentProject();
  const live = useLiveStatus();
  return (
    <header className="topbar">
      <div className="project-switch">
        {project ? (
          <>
            <span className="project-client">{project.client || "Internal"}</span>
            {projects.length > 1 ? (
              <select value={project.id} onChange={(e) => select(e.target.value)} aria-label="Project">
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="project-name">{project.name}</span>
            )}
          </>
        ) : (
          <span className="project-name muted">{missing ? "No board module" : "No project yet"}</span>
        )}
      </div>
      <nav className="tabs" aria-label="Sections">
        <NavLink to="/" end>
          Board
        </NavLink>
        <NavLink to="/meetings">Meetings</NavLink>
        <NavLink to="/team">Team &amp; settings</NavLink>
      </nav>
      <div className="topbar-right">
        {mockEnabled() && (
          <a className="mock-flag" href="?mock=0" title="Sample data, not the real backend. Click to leave.">
            Sample data
          </a>
        )}
        <span className={`live live-${live}`} title={`Live updates: ${live}`}>
          <span className="live-dot" aria-hidden />
          {live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Offline"}
        </span>
      </div>
    </header>
  );
}
