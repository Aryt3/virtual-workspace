import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, setToken } from "@/api/client";
import { keys } from "@/api/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMe, useSession } from "@/session";
import { Confirm, Fact, Field, Group, SaveButton, Section } from "./parts";

export function AccountSection() {
  const me = useMe();
  const { signOut } = useSession();
  const [ask, setAsk] = useState(false);
  return (
    <Section title="Account" description="How you sign in.">
      <Group>
        <dl className="grid gap-1.5">
          <Fact label="Username">{me.username ? <span className="font-mono">{me.username}</span> : "None (sample account)"}</Fact>
          <Fact label="Email">{me.email}</Fact>
        </dl>
      </Group>
      {me.username ? <PasswordForm /> : <p className="type-small text-muted-foreground">A sample account has no password. Sign up to get your own.</p>}
      <Group>
        <div className="flex items-center gap-4">
          <div className="grid flex-1 gap-0.5">
            <p className="type-title">Sign out everywhere</p>
            <p className="type-small text-muted-foreground">Ends your session in this browser and on every other device.</p>
          </div>
          <Button variant="outline" onClick={() => setAsk(true)}>
            Sign out
          </Button>
        </div>
      </Group>
      <Confirm open={ask} onOpenChange={setAsk} title="Sign out everywhere?" description="You will need your username and password to come back, here and on every other device." action="Sign out" onConfirm={signOut} />
    </Section>
  );
}

function PasswordForm() {
  const me = useMe();
  const qc = useQueryClient();
  const config = useQuery({ queryKey: keys.authConfig, queryFn: api.authConfig, staleTime: Infinity });
  const min = config.data?.min_password ?? 8;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const short = next.length > 0 && next.length < min;
  const mismatch = again.length > 0 && again !== next;
  const ready = !!current && next.length >= min && again === next;

  const change = useMutation({
    mutationFn: () => api.changePassword({ current_password: current, new_password: next }),
    onSuccess: ({ token }) => {
      // The old token is revoked. Hand the session the new one with me already in place, so nothing reloads.
      qc.setQueryData([...keys.me, token], me);
      setToken(token);
      setCurrent("");
      setNext("");
      setAgain("");
      toast.success("Password changed. Other devices were signed out.");
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) change.mutate();
      }}
    >
      <Group title="Change password" footer={<SaveButton pending={change.isPending} disabled={!ready}>Change password</SaveButton>}>
        {/* Lets a password manager file the new password under the right account. */}
        <input type="text" name="username" autoComplete="username" value={me.username ?? ""} readOnly hidden />
        <Field label="Current password" htmlFor="pw-current" error={change.isError ? (change.error as Error).message : undefined}>
          <Input id="pw-current" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" className="max-w-xs" aria-invalid={change.isError} />
        </Field>
        <Field label="New password" htmlFor="pw-new" hint={`At least ${min} characters.`} error={short ? `At least ${min} characters.` : undefined}>
          <Input id="pw-new" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" className="max-w-xs" aria-invalid={short} />
        </Field>
        <Field label="Repeat the new password" htmlFor="pw-again" error={mismatch ? "The two do not match." : undefined}>
          <Input id="pw-again" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" className="max-w-xs" aria-invalid={mismatch} />
        </Field>
      </Group>
    </form>
  );
}
