import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type CSSProperties } from "react";
import { api, isMissing, request } from "../api/client";
import { keys } from "../api/hooks";
import type { User } from "../api/types";
import { useMe } from "../session";

/** Settings panel for connecting an outside assistant (a dot or a Grok Bot) to this user's PA inbox.
 *  Self-contained: talks to /api/connect/* directly and only uses the shared panel/button/field styles. */

type TokenStatus = { active: boolean; hint: string | null; created_at: string | null; last_used_at: string | null };
type Instructions = {
  kind: string;
  product: string;
  base_url: string;
  mcp_url: string;
  token_placeholder: string;
  token: TokenStatus;
  http: string;
  mcp: string;
};
type Variant = "http" | "mcp";

const box: CSSProperties = {
  margin: "0 0 8px",
  padding: "8px 10px",
  background: "var(--sheet-2)",
  border: "1px solid var(--rule-2)",
  borderRadius: "var(--r-sm)",
  fontFamily: "var(--mono)",
  fontSize: "0.78rem",
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
};
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 };

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never";
}

export function ConnectPanel() {
  const me = useMe();
  const qc = useQueryClient();
  const queryKey = ["connect", me.id, me.pa_kind] as const;
  const [token, setToken] = useState<string | null>(null); // only ever held here, right after it was created
  const [variant, setVariant] = useState<Variant>("http");
  const [copied, setCopied] = useState<"token" | "text" | null>(null);

  const info = useQuery({ queryKey, queryFn: () => request<Instructions>("GET", "/api/connect/instructions") });
  const setStatus = (status: TokenStatus) =>
    qc.setQueryData<Instructions>(queryKey, (old) => (old ? { ...old, token: status } : old));
  const create = useMutation({
    mutationFn: () => request<TokenStatus & { token: string }>("POST", "/api/connect/token"),
    onSuccess: ({ token: fresh, ...status }) => {
      setToken(fresh);
      setStatus(status);
    },
  });
  const revoke = useMutation({
    mutationFn: () => request<TokenStatus>("DELETE", "/api/connect/token"),
    onSuccess: (status) => {
      setToken(null);
      setStatus(status);
    },
  });

  const copy = async (what: "token" | "text", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      window.setTimeout(() => setCopied((c) => (c === what ? null : c)), 1800);
    } catch {
      setCopied(null);
    }
  };

  const d = info.data;
  if (info.isError) {
    return (
      <section className="panel">
        <h2>Outside assistant</h2>
        <p className="muted">
          {isMissing(info.error)
            ? "The connect module isn't running on this backend, so only the built-in assistant is available."
            : (info.error as Error).message}
        </p>
      </section>
    );
  }
  if (!d) {
    return (
      <section className="panel">
        <h2>Outside assistant</h2>
        <p className="muted">Loading…</p>
      </section>
    );
  }

  const name = d.product === "assistant" ? "outside assistant" : d.product;
  const text = token ? d[variant].split(d.token_placeholder).join(token) : d[variant];
  const busy = create.isPending || revoke.isPending;
  const error = (create.error ?? revoke.error) as Error | null;

  return (
    <section className="panel">
      <h2>Outside assistant</h2>
      <p className="hint" style={{ marginBottom: 10 }}>
        {me.pa_kind === "builtin"
          ? "You use the built-in assistant. To let a dot or a Grok Bot answer for you instead, pick it under Personal assistant, save, then connect it here."
          : `Your ${name} watches an inbox in this workspace and answers scheduling requests for you. It shares when you are free, never what is in your calendar.`}
      </p>

      <dl className="phone-grid">
        <dt>Token</dt>
        <dd>{d.token.active ? <span className="mono">wsp_…{d.token.hint}</span> : "None yet"}</dd>
        {d.token.active && (
          <>
            <dt>Created</dt>
            <dd>{when(d.token.created_at)}</dd>
            <dt>Last used</dt>
            <dd>{when(d.token.last_used_at)}</dd>
          </>
        )}
      </dl>

      {token && (
        <>
          <div style={box} aria-label="Your new connection token">
            {token}
          </div>
          <p className="hint" style={{ marginBottom: 8 }}>
            This is the only time the token is shown. It is already filled into the instructions below. Anyone who has it can answer as your assistant.
          </p>
        </>
      )}

      <div className="option-row" style={{ marginBottom: 12 }}>
        <button
          className="btn btn-sm btn-primary"
          disabled={busy}
          onClick={() => {
            if (!d.token.active || window.confirm(`Rotate the token? Your ${name} stops working until you give it the new one.`)) create.mutate();
          }}
        >
          {create.isPending ? "Creating…" : d.token.active ? "Rotate token" : "Create token"}
        </button>
        {token && (
          <button className="btn btn-sm" onClick={() => copy("token", token)}>
            {copied === "token" ? "Copied" : "Copy token"}
          </button>
        )}
        {d.token.active && (
          <button
            className="btn btn-sm btn-danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Revoke the token? Your ${name} loses access at once.`)) revoke.mutate();
            }}
          >
            Revoke
          </button>
        )}
      </div>
      {error && <p className="error">{error.message}</p>}

      <div style={row}>
        <b style={{ fontSize: "0.86rem" }}>Instructions for your {name}</b>
        <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          {(["http", "mcp"] as const).map((v) => (
            <button key={v} className={`btn btn-sm${variant === v ? " btn-primary" : ""}`} aria-pressed={variant === v} onClick={() => setVariant(v)}>
              {v === "http" ? "HTTPS" : "MCP"}
            </button>
          ))}
        </span>
      </div>
      <p className="hint" style={{ marginBottom: 8 }}>
        {variant === "http"
          ? "Paste this into your assistant. It works for any assistant that can make web requests."
          : `Paste this into your assistant if it can add a custom MCP server. The server is ${d.mcp_url}.`}
        {!token && " Create or rotate the token to have it filled in; otherwise replace the placeholder yourself."}
      </p>
      <pre style={{ ...box, maxHeight: 260, overflow: "auto" }} tabIndex={0} aria-label="Setup instructions">
        {text}
      </pre>
      <div className="option-row">
        <button className="btn btn-sm" onClick={() => copy("text", text)}>
          {copied === "text" ? "Copied" : "Copy instructions"}
        </button>
      </div>

      {me.pa_kind === "grok" && <GrokWebhook key={me.id} me={me} />}
    </section>
  );
}

/** Optional: a Grok routine's webhook trigger, so the workspace can tell the bot to check its inbox now. */
function GrokWebhook({ me }: { me: User }) {
  const qc = useQueryClient();
  const config = (me.pa_config ?? {}) as Record<string, unknown>;
  const [url, setUrl] = useState(typeof config.webhook_url === "string" ? config.webhook_url : "");
  const [key, setKey] = useState(typeof config.webhook_key === "string" ? config.webhook_key : "");
  const urlOk = url === "" || /^https?:\/\/\S+$/.test(url);
  const save = useMutation({
    mutationFn: () => api.patchUser(me.id, { pa_config: { ...config, webhook_url: url.trim(), webhook_key: key.trim() } }),
    onSuccess: (u) => qc.setQueryData<User[]>(keys.users, (l) => l?.map((x) => (x.id === u.id ? u : x))),
  });
  return (
    <form
      style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (urlOk) save.mutate();
      }}
    >
      <label className="field">
        <span>Routine webhook URL (optional)</span>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-invalid={!urlOk} />
        <span className={urlOk ? "hint" : "error"}>
          {urlOk ? "From the webhook trigger of your Grok routine. The workspace calls it when a request is waiting, so the bot answers at once." : "Enter a full web address starting with https://"}
        </span>
      </label>
      <label className="field">
        <span>Webhook key</span>
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
      </label>
      <div className="option-row">
        <button className="btn btn-sm" disabled={!urlOk || save.isPending}>
          {save.isPending ? "Saving…" : "Save webhook"}
        </button>
        {save.isSuccess && !save.isPending && <span className="ok">Saved</span>}
        {save.isError && <span className="error">{(save.error as Error).message}</span>}
      </div>
    </form>
  );
}
