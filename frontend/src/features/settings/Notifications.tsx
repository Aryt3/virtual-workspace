import { useMutation, useQuery } from "@tanstack/react-query";
import { MessageSquare, Phone } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, isMissing } from "@/api/client";
import { keys } from "@/api/hooks";
import { formatHours, StatusBadge } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/session";
import { Confirm, Fact, Field, Group, SaveButton, Section, useSaveProfile } from "./parts";

const E164 = /^\+[1-9]\d{6,14}$/;
const usd = (n: number, digits = 2) => `$${n.toFixed(digits)}`;

/** Where agents may reach me outside the app, what that has cost today, and a way to try it. */
export function NotificationsSection() {
  const me = useMe();
  const [phone, setPhone] = useState(me.phone_number ?? "");
  const clean = phone.replace(/[\s()-]/g, "");
  const valid = clean === "" || E164.test(clean);
  const save = useSaveProfile("Phone number saved");

  return (
    <Section title="Notifications" description="A question that needs you always lands in your inbox. With a phone number, agents can also text or call you about it.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate({ phone_number: clean || null });
        }}
      >
        <Group footer={<SaveButton pending={save.isPending} disabled={!valid || clean === (me.phone_number ?? "")} />}>
          <Field
            label="Phone number"
            htmlFor="phone"
            error={valid ? undefined : "Use the international format: + then country code and number, for example +447700900123."}
            hint={`International format, starting with +. You are only texted or called inside your working hours (${formatHours(me.work_start, me.work_end)}).`}
          >
            <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+447700900123" inputMode="tel" autoComplete="tel" aria-invalid={!valid} className="max-w-xs font-mono" />
          </Field>
        </Group>
      </form>
      <PhoneConnector />
    </Section>
  );
}

function PhoneConnector() {
  const me = useMe();
  const status = useQuery({ queryKey: keys.phone, queryFn: api.phoneStatus, refetchInterval: 60_000 });
  const [ask, setAsk] = useState<"sms" | "call" | null>(null);
  const test = useMutation({
    mutationFn: (mode: "sms" | "call") => api.phoneTest(me.id, mode),
    onSuccess: (_r, mode) => {
      toast.success(mode === "sms" ? "Text sent. Check your phone." : "Calling you now.");
      status.refetch();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (status.isError)
    return (
      <Group title="Texts and calls">
        <p className="type-small text-muted-foreground">{isMissing(status.error) ? "Texts and calls are not set up for this workspace. Questions stay in the app." : (status.error as Error).message}</p>
      </Group>
    );
  const s = status.data;
  if (!s) return <Skeleton className="h-44 w-full rounded-lg" />;

  const spent = Math.min(100, (s.spent_today_usd / Math.max(0.01, s.daily_cap_usd)) * 100);
  const left = s.remaining_today_usd ?? Math.max(0, s.daily_cap_usd - s.spent_today_usd);
  const canTest = s.enabled && !!me.phone_number && left > 0 && !test.isPending;
  const why = !s.enabled ? "Texts and calls are switched off for this workspace." : !me.phone_number ? "Save your phone number to try it." : left <= 0 ? "Today's budget is used up. It resets at midnight." : null;
  const price = ask === "sms" ? s.prices_usd?.sms_segment : s.prices_usd?.call_minute;

  return (
    <>
      <Group
        title="Texts and calls"
        footer={
          <>
            {why && <span className="type-small mr-auto text-muted-foreground">{why}</span>}
            <Button variant="outline" disabled={!canTest} onClick={() => setAsk("sms")}>
              <MessageSquare strokeWidth={1.5} />
              Send a test text
            </Button>
            <Button variant="outline" disabled={!canTest} onClick={() => setAsk("call")}>
              <Phone strokeWidth={1.5} />
              Call me
            </Button>
          </>
        }
      >
        <div className="grid gap-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-13 font-medium">Spent today</span>
            <span className="font-mono text-13">
              {usd(s.spent_today_usd)} <span className="text-muted-foreground">of {usd(s.daily_cap_usd)}</span>
            </span>
          </div>
          <Progress value={spent} aria-label="Today's spend against the daily cap" className="h-1.5" />
          <p className="text-xs text-muted-foreground">{usd(left)} left today. When the cap is reached, questions stay in the app until midnight.</p>
        </div>
        <dl className="grid gap-1.5 border-t pt-4">
          <Fact label="Status">{s.enabled ? <StatusBadge status="done" label="On" /> : <Badge variant="outline" className="font-medium text-muted-foreground">Off</Badge>}</Fact>
          <Fact label="Sent from">
            <span className="font-mono">{s.number ?? "No number yet"}</span>
          </Fact>
          {s.prices_usd && (
            <Fact label="Cost">
              <span className="font-mono">
                {usd(s.prices_usd.sms_segment, 3)} a text · {usd(s.prices_usd.call_minute, 3)} a call minute
              </span>
            </Fact>
          )}
        </dl>
      </Group>

      <Confirm
        open={ask !== null}
        onOpenChange={(o) => !o && setAsk(null)}
        title={ask === "call" ? "Call your phone now?" : "Send a real text message?"}
        description={
          <>
            {ask === "call" ? "A real call will be placed to " : "A real text message will be sent to "}
            <span className="font-mono text-foreground">{me.phone_number}</span>
            {price !== undefined ? `, at about ${usd(price, 3)} ${ask === "call" ? "a minute" : "a message"} from today's budget.` : ". It counts against today's budget."}
          </>
        }
        action={ask === "call" ? "Call me" : "Send text"}
        onConfirm={() => ask && test.mutate(ask)}
      />
    </>
  );
}
