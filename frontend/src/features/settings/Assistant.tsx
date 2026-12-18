import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Lock } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { isMissing, request } from "@/api/client";
import type { PaKind, User } from "@/api/types";
import { formatDateTime, SourceIcon, StatusBadge } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PA_KINDS } from "@/features/auth/Setup";
import { cn } from "@/lib/utils";
import { useMe } from "@/session";
import { Confirm, Fact, Field, Group, SaveButton, Section, useSaveProfile } from "./parts";

/*
 * Who answers scheduling requests for me: the built-in assistant, or my own dot or Grok Bot.
 * An outside assistant cannot be pushed to, so it watches an inbox here with a token; this page issues that
 * token and the text to paste into the assistant.
 */

interface TokenStatus {
  active: boolean;
  hint: string | null;
  created_at: string | null;
  last_used_at: string | null;
}
interface Instructions {
  kind: string;
  product: string;
  base_url: string;
  mcp_url: string;
  token_placeholder: string;
  token: TokenStatus;
  http: string;
  mcp: string;
}

const LINE: Record<PaKind, string> = {
  builtin: "Answers from the calendar you keep in Virtual Workspace.",
  dots: "Your own dot answers scheduling requests for you.",
  grok: "Your Grok Bot answers scheduling requests for you.",
};
const SOURCE: Record<PaKind, string> = { builtin: "pa", dots: "dots", grok: "grok" };
const DEFAULT_TIMEOUT = 60;

/** The token's timestamps come without an offset; they are UTC. */
const utc = (iso: string) => (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);

const connectKey = (userId: string) => ["connect", userId] as const;

export function AssistantSection() {
  const me = useMe();
  const save = useSaveProfile("Assistant changed");
  const external = me.pa_kind !== "builtin";
  // The token belongs to me, not to a kind; the instructions are worded for the assistant I picked.
  const info = useQuery({
    queryKey: [...connectKey(me.id), me.pa_kind],
    queryFn: () => request<Instructions>("GET", "/api/connect/instructions"),
    enabled: external,
    retry: false,
  });
  const token = info.data?.token;

  const state = (kind: PaKind): "connected" | "waiting" | "off" => {
    if (kind === "builtin") return "connected";
    if (kind !== me.pa_kind || !token?.active) return "off";
    return token.last_used_at ? "connected" : "waiting";
  };

  return (
    <Section title="Personal assistant" description="Your PA answers when the workspace needs a time from you. Whichever you choose, it offers free slots and nothing else.">
      <div role="radiogroup" aria-label="Personal assistant" className="grid gap-2">
        {PA_KINDS.map((k) => {
          const on = me.pa_kind === k.value;
          const s = state(k.value);
          return (
            <button
              key={k.value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={save.isPending}
              onClick={() => !on && save.mutate({ pa_kind: k.value })}
              className={cn(
                "flex items-start gap-3 rounded-lg border p-3 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                on ? "border-brand bg-brand-subtle/50" : "hover:border-border-strong",
              )}
            >
              <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-brand" : "border-border-strong")}>
                {on && <span className="size-2 rounded-full bg-brand" />}
              </span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex items-center gap-2">
                  <SourceIcon source={SOURCE[k.value]} tooltip={false} />
                  <span className="type-title">{k.label}</span>
                </span>
                <span className="type-small text-muted-foreground">{LINE[k.value]}</span>
                <span className="mt-1 flex items-center gap-1.5 text-xs text-foreground-secondary">
                  <Lock className="size-3" strokeWidth={1.75} aria-hidden />
                  Shares free slots only
                </span>
              </span>
              {s === "connected" ? (
                <StatusBadge status="done" label="Connected" />
              ) : (
                <Badge variant="outline" className="font-medium text-muted-foreground">
                  {s === "waiting" ? "Waiting for it to check in" : "Not connected"}
                </Badge>
              )}
            </button>
          );
        })}
      </div>

      {external ? (
        info.isError ? (
          <Group title="Connection">
            <p className="type-small text-muted-foreground">
              {isMissing(info.error) ? "Outside assistants cannot be connected here yet. Until then the built-in assistant answers for you." : (info.error as Error).message}
            </p>
          </Group>
        ) : !info.data ? (
          <Skeleton className="h-48 w-full rounded-lg" />
        ) : (
          <>
            <Connection key={me.pa_kind} me={me} info={info.data} />
            <ReplyTime key={`reply-${me.pa_kind}`} me={me} name={info.data.product} />
            {me.pa_kind === "grok" && <GrokWebhook me={me} />}
          </>
        )
      ) : (
        <AlwaysAsk me={me} />
      )}
    </Section>
  );
}

// ---- built-in ------------------------------------------------------------------------------------------

function AlwaysAsk({ me }: { me: User }) {
  const save = useSaveProfile();
  const on = me.pa_config?.always_ask === true;
  return (
    <Group>
      <div className="flex items-start gap-4">
        <div className="grid flex-1 gap-0.5">
          <label htmlFor="always-ask" className="type-title">
            Ask me before accepting a meeting
          </label>
          <p className="type-small text-muted-foreground">
            Off: your PA accepts a slot that is free and inside your working hours, and only asks about the rest. On: every proposed slot comes to you as a hold to confirm.
          </p>
        </div>
        <Switch id="always-ask" checked={on} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ pa_config: { ...me.pa_config, always_ask: v } })} />
      </div>
    </Group>
  );
}

// ---- outside assistant: token and paste-in instructions ------------------------------------------------

function Connection({ me, info }: { me: User; info: Instructions }) {
  const qc = useQueryClient();
  const key = [...connectKey(me.id), me.pa_kind];
  const [fresh, setFresh] = useState<string | null>(null); // shown once, right after it was created
  const [variant, setVariant] = useState<"http" | "mcp">("http");
  const [ask, setAsk] = useState<"rotate" | "revoke" | null>(null);
  const setStatus = (token: TokenStatus) => qc.setQueryData<Instructions>(key, (old) => (old ? { ...old, token } : old));

  const create = useMutation({
    mutationFn: () => request<TokenStatus & { token: string }>("POST", "/api/connect/token"),
    onSuccess: ({ token, ...status }) => {
      setFresh(token);
      setStatus(status);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const revoke = useMutation({
    mutationFn: () => request<TokenStatus>("DELETE", "/api/connect/token"),
    onSuccess: (status) => {
      setFresh(null);
      setStatus(status);
      toast.success("Token revoked");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const name = info.product === "assistant" ? "assistant" : info.product;
  const text = fresh ? info[variant].split(info.token_placeholder).join(fresh) : info[variant];
  const busy = create.isPending || revoke.isPending;
  const { token } = info;

  return (
    <>
      <Group
        title="Connection token"
        description={`Your ${name} signs in to its inbox here with this token. Anyone who has it can answer as your assistant.`}
        footer={
          <>
            {token.active && (
              <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" disabled={busy} onClick={() => setAsk("revoke")}>
                Revoke
              </Button>
            )}
            <Button variant={token.active ? "outline" : "default"} disabled={busy} onClick={() => (token.active ? setAsk("rotate") : create.mutate())}>
              {create.isPending ? "Creating…" : token.active ? "Rotate token" : "Create token"}
            </Button>
          </>
        }
      >
        {token.active ? (
          <dl className="grid gap-1.5">
            <Fact label="Token">
              <span className="font-mono">wsp_…{token.hint}</span>
            </Fact>
            <Fact label="Created">{token.created_at ? formatDateTime(utc(token.created_at)) : "Unknown"}</Fact>
            <Fact label="Last used">{token.last_used_at ? formatDateTime(utc(token.last_used_at)) : "Not yet"}</Fact>
          </dl>
        ) : (
          <p className="type-small text-muted-foreground">No token yet. Until your {name} is connected, the built-in assistant answers for you.</p>
        )}
        {fresh && (
          <div className="grid gap-2 rounded-lg border border-status-attention-border bg-status-attention-subtle p-3">
            <p className="text-13 text-status-attention-text">Copy it now. This is the only time the token is shown; it is already filled into the instructions below.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md border bg-background px-2 py-1.5 font-mono text-xs" aria-label="Your new connection token">
                {fresh}
              </code>
              <CopyButton value={fresh} label="Copy token" />
            </div>
          </div>
        )}
      </Group>

      <Group title={`Instructions for your ${name}`} description="Paste this into your assistant once. It tells it where its inbox is and how to answer.">
        <div className="flex items-center gap-2">
          <Tabs value={variant} onValueChange={(v) => setVariant(v as "http" | "mcp")}>
            <TabsList>
              <TabsTrigger value="http">HTTPS</TabsTrigger>
              <TabsTrigger value="mcp">MCP</TabsTrigger>
            </TabsList>
          </Tabs>
          <span className="type-small min-w-0 flex-1 truncate text-muted-foreground">
            {variant === "http" ? "For any assistant that can make web requests." : "For an assistant that can add a custom MCP server."}
          </span>
          <CopyButton value={text} label="Copy" />
        </div>
        <pre tabIndex={0} aria-label="Setup instructions" className="max-h-64 overflow-auto rounded-lg border bg-subtle p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {text}
        </pre>
        {!fresh && <p className="text-xs text-muted-foreground">{token.active ? "Rotate the token to have a new one filled in, or replace the placeholder with the one you saved." : "Create a token and it is filled in for you."}</p>}
      </Group>

      <Confirm
        open={ask === "rotate"}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Rotate the token?"
        description={`Your ${name} stops working until you give it the new token.`}
        action="Rotate token"
        onConfirm={() => create.mutate()}
      />
      <Confirm
        open={ask === "revoke"}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Revoke the token?"
        description={`Your ${name} loses access at once. The built-in assistant answers for you until you connect it again.`}
        action="Revoke"
        destructive
        onConfirm={() => revoke.mutate()}
      />
    </>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        } catch {
          toast.error("Could not copy. Select the text and copy it yourself.");
        }
      }}
    >
      {copied ? <Check strokeWidth={1.5} /> : <Copy strokeWidth={1.5} />}
      {copied ? "Copied" : label}
    </Button>
  );
}

// ---- outside assistant: how long it may take, and the Grok trigger -------------------------------------

function ReplyTime({ me, name }: { me: User; name: string }) {
  const save = useSaveProfile("Reply time saved");
  const stored = Number(me.pa_config?.reply_timeout_seconds) || DEFAULT_TIMEOUT;
  const [value, setValue] = useState(String(stored));
  const seconds = Number(value);
  const valid = Number.isInteger(seconds) && seconds >= 10 && seconds <= 3600;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate({ pa_config: { ...me.pa_config, reply_timeout_seconds: seconds } });
      }}
    >
      <Group title="Time to answer" footer={<SaveButton pending={save.isPending} disabled={!valid || seconds === stored} />}>
        <Field
          label={`How long your ${name === "assistant" ? "assistant" : name} may take`}
          htmlFor="reply-timeout"
          error={valid ? undefined : "Enter a whole number of seconds between 10 and 3600."}
          hint="After this the workspace stops waiting and answers for you from the calendar kept here, with a note in the meeting. Give an assistant that only checks every few minutes more time."
        >
          <div className="flex items-center gap-2">
            <Input id="reply-timeout" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ""))} aria-invalid={!valid} className="w-24 font-mono" />
            <span className="text-13 text-muted-foreground">seconds</span>
          </div>
        </Field>
      </Group>
    </form>
  );
}

function GrokWebhook({ me }: { me: User }) {
  const save = useSaveProfile("Webhook saved");
  const config = me.pa_config ?? {};
  const stored = { url: typeof config.webhook_url === "string" ? config.webhook_url : "", key: typeof config.webhook_key === "string" ? config.webhook_key : "" };
  const [url, setUrl] = useState(stored.url);
  const [key, setKey] = useState(stored.key);
  const valid = url.trim() === "" || /^https?:\/\/\S+$/.test(url.trim());
  const dirty = url.trim() !== stored.url || key.trim() !== stored.key;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate({ pa_config: { ...config, webhook_url: url.trim(), webhook_key: key.trim() } });
      }}
    >
      <Group
        title="Routine webhook"
        description="Optional. With the webhook trigger of your Grok routine, the workspace tells the bot the moment a request is waiting instead of waiting for it to look."
        footer={<SaveButton pending={save.isPending} disabled={!valid || !dirty} />}
      >
        <Field label="Webhook URL" htmlFor="grok-url" error={valid ? undefined : "Enter a full web address starting with https://"}>
          <Input id="grok-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-invalid={!valid} autoComplete="off" />
        </Field>
        <Field label="Webhook key" htmlFor="grok-key" hint="Sent as a bearer token with each call.">
          <Input id="grok-key" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        </Field>
      </Group>
    </form>
  );
}
