import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import { keys } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/session";
import { AuthLayout, Field } from "./AuthLayout";

export function SignUpPage() {
  const { signIn } = useSession();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const config = useQuery({ queryKey: keys.authConfig, queryFn: api.authConfig, retry: false });
  const min = config.data?.min_password ?? 8;
  const signup = useMutation({
    mutationFn: () => api.signup({ name: name.trim(), username: username.trim().toLowerCase(), password }),
    onSuccess: (r) => signIn(r, { firstRun: true }),
  });

  return (
    <AuthLayout
      title="Create your account"
      description="Two more questions after this, then you are in."
      footer={
        <>
          Already have an account?{" "}
          <Link to="/sign-in" className="text-brand underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          signup.mutate();
        }}
      >
        <Field label="Name" htmlFor="name">
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus required />
        </Field>
        <Field label="Username" htmlFor="username" hint="3 to 32 characters: letters, digits, dot, dash or underscore.">
          <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}" required />
        </Field>
        <Field label="Password" htmlFor="password" hint={`At least ${min} characters.`}>
          <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={min} required />
        </Field>
        {signup.isError && (
          <p role="alert" className="type-small text-destructive">
            {(signup.error as Error).message}
          </p>
        )}
        <Button disabled={signup.isPending}>{signup.isPending ? "Creating account…" : "Create account"}</Button>
      </form>
    </AuthLayout>
  );
}
