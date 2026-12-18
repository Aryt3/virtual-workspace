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
  const [invite, setInvite] = useState("");
  const config = useQuery({ queryKey: keys.authConfig, queryFn: api.authConfig, retry: false });
  const min = config.data?.min_password ?? 8;
  const inviteRequired = config.data?.invite_required ?? false;
  // Checked on submit and shown under each field; a field's message leaves as soon as it is valid again.
  const [tried, setTried] = useState(false);
  const errors = {
    name: name.trim() ? null : "Enter your name.",
    username: /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(username.trim()) ? null : username.trim() ? "Use 3 to 32 letters, digits, dots, dashes or underscores, starting with a letter or digit." : "Choose a username.",
    password: password.length >= min ? null : password ? `Use at least ${min} characters.` : "Choose a password.",
    invite: !inviteRequired || invite.trim() ? null : "Enter the invite code you were given.",
  };
  const shown = tried ? errors : { name: null, username: null, password: null, invite: null };
  const signup = useMutation({
    mutationFn: () => api.signup({ name: name.trim(), username: username.trim().toLowerCase(), password, invite_code: inviteRequired ? invite.trim() : undefined }),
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
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          const first = (["name", "username", "password", "invite"] as const).find((k) => errors[k]);
          if (first) return document.getElementById(first)?.focus();
          signup.mutate();
        }}
      >
        <Field label="Name" htmlFor="name" error={shown.name}>
          <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" autoFocus aria-invalid={!!shown.name} aria-describedby={shown.name ? "name-error" : undefined} />
        </Field>
        <Field label="Username" htmlFor="username" hint="3 to 32 characters: letters, digits, dot, dash or underscore." error={shown.username}>
          <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" aria-invalid={!!shown.username} aria-describedby={shown.username ? "username-error" : undefined} />
        </Field>
        <Field label="Password" htmlFor="password" hint={`At least ${min} characters.`} error={shown.password}>
          <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" aria-invalid={!!shown.password} aria-describedby={shown.password ? "password-error" : undefined} />
        </Field>
        {inviteRequired && (
          <Field label="Invite code" htmlFor="invite" hint="This workspace is invite-only. Ask whoever set it up." error={shown.invite}>
            <Input id="invite" value={invite} onChange={(e) => setInvite(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={!!shown.invite} aria-describedby={shown.invite ? "invite-error" : undefined} />
          </Field>
        )}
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
