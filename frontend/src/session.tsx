import { createContext, useContext, useState, type ReactNode } from "react";
import { getUserId, setUserId } from "./api/client";
import { useProjects, useUsers } from "./api/hooks";
import type { Project, User } from "./api/types";

interface Session {
  me: User | null;
  loading: boolean;
  signIn(id: string): void;
  signOut(): void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(getUserId());
  const users = useUsers();
  const me = users.data?.find((u) => u.id === id) ?? null;
  const value: Session = {
    me,
    loading: users.isLoading,
    signIn(next) {
      setUserId(next);
      setId(next);
    },
    signOut() {
      setUserId(null);
      setId(null);
    },
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("SessionProvider missing");
  return s;
}

/** Only call below the signed-in shell. */
export function useMe(): User {
  const { me } = useSession();
  if (!me) throw new Error("not signed in");
  return me;
}

const PROJECT_KEY = "workbench.projectId";

interface CurrentProject {
  project: Project | null;
  projects: Project[];
  missing: boolean;
  loading: boolean;
  select(id: string): void;
}
const ProjectContext = createContext<CurrentProject | null>(null);

/** The project the user last looked at, falling back to the first one. Null while loading or with no board module. */
export function ProjectProvider({ children }: { children: ReactNode }) {
  const projects = useProjects();
  const [stored, setStored] = useState(() => localStorage.getItem(PROJECT_KEY));
  const list = projects.data ?? [];
  const value: CurrentProject = {
    project: list.find((p) => p.id === stored) ?? list[0] ?? null,
    projects: list,
    missing: projects.isError,
    loading: projects.isLoading,
    select(id) {
      localStorage.setItem(PROJECT_KEY, id);
      setStored(id);
    },
  };
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useCurrentProject(): CurrentProject {
  const p = useContext(ProjectContext);
  if (!p) throw new Error("ProjectProvider missing");
  return p;
}
