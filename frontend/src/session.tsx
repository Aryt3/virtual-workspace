import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, getToken, onTokenChange, setToken } from "@/api/client";
import { keys, useProjects } from "@/api/hooks";
import type { AuthResult, Project, User } from "@/api/types";

/*
 * Who is signed in. The token lives in localStorage (api/client.ts); `me` is GET /api/auth/me for that token.
 * Any request that comes back 401 clears the token, which lands here and shows the sign-in page.
 */

interface Session {
  me: User | null;
  loading: boolean;
  /** True right after sign-up, until the first-run setup is finished or skipped. */
  needsSetup: boolean;
  signIn(result: AuthResult, opts?: { firstRun?: boolean }): void;
  signOut(): void;
  finishSetup(): void;
  /** Put a fresh copy of my user (from PATCH /api/users/{id} or a live event) into the session. */
  setMe(user: User): void;
}

const SessionContext = createContext<Session | null>(null);
const SETUP_KEY = "vw.setup"; // id of the user who still has to go through first-run setup

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const token = useSyncExternalStore(onTokenChange, getToken);
  const [setupFor, setSetupFor] = useState(() => localStorage.getItem(SETUP_KEY));
  const meQuery = useQuery({
    queryKey: [...keys.me, token],
    queryFn: api.me,
    enabled: !!token,
    retry: false,
    staleTime: Infinity,
  });
  const me = token ? (meQuery.data ?? null) : null;

  const value: Session = {
    me,
    loading: !!token && meQuery.isLoading,
    needsSetup: !!me && setupFor === me.id,
    signIn(result, opts) {
      if (opts?.firstRun) {
        localStorage.setItem(SETUP_KEY, result.user.id);
        setSetupFor(result.user.id);
      }
      qc.clear(); // nothing cached for a previous user may survive
      qc.setQueryData([...keys.me, result.token], result.user);
      setToken(result.token);
    },
    signOut() {
      void api.logout().catch(() => undefined);
      setToken(null);
      qc.clear();
    },
    finishSetup() {
      localStorage.removeItem(SETUP_KEY);
      setSetupFor(null);
    },
    setMe(user) {
      qc.setQueryData([...keys.me, token], user);
      qc.setQueryData<User[]>(keys.users, (l) => l?.map((x) => (x.id === user.id ? user : x)));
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

const PROJECT_KEY = "vw.projectId";

interface CurrentProject {
  project: Project | null;
  projects: Project[];
  missing: boolean;
  loading: boolean;
  select(id: string): void;
}
const ProjectContext = createContext<CurrentProject | null>(null);

/** The project the user last looked at, falling back to the first one. Null while loading or when there is none. */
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
