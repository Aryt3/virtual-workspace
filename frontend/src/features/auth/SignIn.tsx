import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, isMissing } from "@/api/client";
import { keys } from "@/api/hooks";
import type { AuthResult, UserIn } from "@/api/types";
import { UserAvatar } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/session";
import { AuthLayout, Field } from "./AuthLayout";

export function SignInPage() {
  const { signIn } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const login = useMutation({
    mutationFn: () => api.login({ username: username.trim(), password }),
    onSuccess: (r) => signIn(r),
  });
  const config = useQuery({ queryKey: keys.authConfig, queryFn: api.authConfig, retry: false });
  const [tried, setTried] = useState(false);
  const missing = { username: tried && !username.trim() ? "Enter your username." : null, password: tried && !password ? "Enter your password." : null };

  return (
    <AuthLayout
      title="Sign in"
      description="Your team and their agents, on one project."
      footer={
        <>
          New here?{" "}
          <Link to="/sign-up" className="text-brand underline-offset-4 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!username.trim()) return document.getElementById("username")?.focus();
          if (!password) return document.getElementById("password")?.focus();
          login.mutate();
        }}
      >
        <Field label="Username" htmlFor="username" error={missing.username}>
          <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus aria-invalid={!!missing.username} />
        </Field>
        <Field label="Password" htmlFor="password" error={missing.password}>
          <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-invalid={!!missing.password} />
        </Field>
        {login.isError && (
          <p role="alert" className="type-small text-destructive">
            {(login.error as Error).message}
          </p>
        )}
        <Button disabled={login.isPending}>{login.isPending ? "Signing in…" : "Sign in"}</Button>
      </form>

      {config.isLoading && <Skeleton className="mt-6 h-9 w-full" />}
      {config.isError && (
        <p className="type-small mt-6 text-muted-foreground">The workspace is not reachable right now. Try again in a moment.</p>
      )}
      {config.data?.dev_mode && <DemoAccounts users={config.data.demo_users} onSignedIn={signIn} />}
    </AuthLayout>
  );
}

// Used when POST /api/dev/seed is not available on this backend.
const SAMPLE_TEAM: UserIn[] = [
  { name: "Mara Lindqvist", email: "mara@studio.test", expertise: ["frontend", "react", "accessibility"] },
  { name: "Tomasz Wierzbicki", email: "tomasz@studio.test", expertise: ["python", "backend", "postgres"] },
  { name: "Aiko Brandt", email: "aiko@studio.test", expertise: ["devops", "docker", "payments"], timezone: "Europe/London" },
  { name: "Jonas Feld", email: "jonas@studio.test", expertise: ["product", "qa", "client"] },
];

/** Dev mode only: one-click login as any account, and a way to create a sample team when there is nobody. */
function DemoAccounts({ users, onSignedIn }: { users: { id: string; name: string; expertise: string[] }[]; onSignedIn: (r: AuthResult) => void }) {
  const qc = useQueryClient();
  const login = useMutation({ mutationFn: (id: string) => api.devLogin(id), onSuccess: onSignedIn });
  const seed = useMutation({
    mutationFn: async () => {
      let projectId: string | undefined;
      try {
        projectId = (await api.seed()).project.id; // users, a project, its tasks and one task offer
      } catch (e) {
        if (!isMissing(e)) throw e;
        for (const u of SAMPLE_TEAM) await api.createUser(u);
      }
      // A believable calendar for each of them, what the manager knows and a booked meeting; then two runs with agents.
      for (const step of [() => api.seedCalendars(projectId), api.seedRuns]) {
        try {
          await step();
        } catch (e) {
          if (!isMissing(e)) throw e;
        }
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.authConfig }),
  });
  const error = (login.error ?? seed.error) as Error | null;

  return (
    <section className="mt-6 border-t pt-4" aria-labelledby="demo-h">
      <div className="flex items-baseline justify-between">
        <h2 id="demo-h" className="text-13 font-medium">
          Demo accounts
        </h2>
        <span className="text-xs text-muted-foreground">Development mode</span>
      </div>
      {users.length > 0 ? (
        <ul className="-mx-2 mt-2">
          {users.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                onClick={() => login.mutate(u.id)}
                disabled={login.isPending}
                className="flex h-11 w-full items-center gap-3 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <UserAvatar user={u} size={24} />
                <span className="grid min-w-0 flex-1 leading-tight">
                  <span className="truncate text-sm font-medium">{u.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{u.expertise.join(", ") || "No expertise set"}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-2 grid gap-3">
          <p className="type-small text-muted-foreground">Nobody here yet. Add a sample team of four with a project to explore.</p>
          <Button type="button" variant="outline" onClick={() => seed.mutate()} disabled={seed.isPending}>
            {seed.isPending ? "Adding team…" : "Add sample team"}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="type-small mt-2 text-destructive">
          {error.message}
        </p>
      )}
    </section>
  );
}
