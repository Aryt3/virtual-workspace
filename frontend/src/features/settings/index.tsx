import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, isMissing } from "@/api/client";
import { keys, useUsers } from "@/api/hooks";
import type { PaKind, User } from "@/api/types";
import { ConnectPanel } from "./ConnectPanel";
import { Avatar } from "@/legacy/ui";
import { PageHeader, TimeSelect, TimeZoneSelect } from "@/components/app";
import { Button } from "@/components/ui/button";
import { LegacyPage } from "@/legacy/LegacyPage";
import { useMe, useSession } from "@/session";

const E164 = /^\+[1-9]\d{6,14}$/;
const PA_KINDS: { id: PaKind; label: string; note: string }[] = [
  { id: "builtin", label: "Built-in", note: "Reads the calendar you keep in Virtual Workspace." },
  { id: "dots", label: "Dots", note: "Your Dots assistant answers for you." },
  { id: "grok", label: "Grok", note: "Your Grok assistant answers for you." },
];

export function SettingsPage() {
  const me = useMe();
  const users = useUsers();
  return (
    // Ported from the old UI as is; phase two rebuilds this screen on the design system.
    <LegacyPage>
    <div className="settings">
      <PageHeader title="Settings" className="mb-4" />
      <div className="settings-grid">
        <ProfileForm key={me.id + me.created_at} me={me} />
        <div className="settings-side">
          <PhoneStatusPanel />
          <ConnectPanel />
          <section className="panel">
            <h2>Team</h2>
            <ul className="team">
              {(users.data ?? []).map((u) => (
                <li key={u.id}>
                  <Avatar user={u} size={30} />
                  <div>
                    <b>{u.name}</b>
                    <span className="muted">
                      {u.work_start} to {u.work_end}, {u.timezone}
                    </span>
                    <ul className="tags">
                      {u.expertise.map((x) => (
                        <li key={x} className="tag">
                          {x}
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
    </LegacyPage>
  );
}

function ProfileForm({ me }: { me: User }) {
  const { setMe } = useSession();
  const [expertise, setExpertise] = useState<string[]>(me.expertise);
  const [tag, setTag] = useState("");
  const [phone, setPhone] = useState(me.phone_number ?? "");
  const [tz, setTz] = useState(me.timezone);
  const [start, setStart] = useState(me.work_start);
  const [end, setEnd] = useState(me.work_end);
  const [pa, setPa] = useState<PaKind>(me.pa_kind);
  const phoneOk = phone === "" || E164.test(phone.replace(/\s/g, ""));

  const save = useMutation({
    mutationFn: () =>
      api.patchUser(me.id, {
        expertise,
        phone_number: phone ? phone.replace(/\s/g, "") : null,
        timezone: tz,
        work_start: start,
        work_end: end,
        pa_kind: pa,
      }),
    onSuccess: setMe,
  });

  const addTag = () => {
    const t = tag.trim().toLowerCase();
    if (t && !expertise.includes(t)) setExpertise([...expertise, t]);
    setTag("");
  };

  return (
    <form
      className="panel profile"
      onSubmit={(e) => {
        e.preventDefault();
        if (phoneOk) save.mutate();
      }}
    >
      <div className="profile-head">
        <Avatar user={me} size={44} />
        <div>
          <h2>{me.name}</h2>
          <span className="muted">{me.email}</span>
        </div>
      </div>

      <fieldset className="field">
        <legend>Expertise</legend>
        <p className="hint">Used to match you with tasks when someone picks auto-match.</p>
        <div className="tag-edit">
          {expertise.map((x) => (
            <span key={x} className="tag tag-removable">
              {x}
              <button type="button" aria-label={`Remove ${x}`} onClick={() => setExpertise(expertise.filter((y) => y !== x))}>
                ×
              </button>
            </span>
          ))}
          <input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTag();
              }
            }}
            onBlur={addTag}
            placeholder="Add a skill"
            aria-label="Add a skill"
          />
        </div>
      </fieldset>

      <label className="field">
        <span>Phone number</span>
        <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+447700900123" inputMode="tel" aria-invalid={!phoneOk} />
        <span className={phoneOk ? "hint" : "error"}>
          {phoneOk ? "International format. Agents can text or call you here during working hours." : "Use international format: + then country code and number, no spaces."}
        </span>
      </label>

      <div className="field-row">
        <label className="field">
          <span>Time zone</span>
          <TimeZoneSelect value={tz} onChange={setTz} />
        </label>
        <label className="field">
          <span>Work starts</span>
          <TimeSelect value={start} onChange={setStart} aria-label="Work starts" className="w-full" />
        </label>
        <label className="field">
          <span>Work ends</span>
          <TimeSelect value={end} onChange={setEnd} aria-label="Work ends" className="w-full" />
        </label>
      </div>

      <fieldset className="field">
        <legend>Personal assistant</legend>
        <div className="pa-kinds">
          {PA_KINDS.map((k) => (
            <label key={k.id} className={`mode-choice${pa === k.id ? " on" : ""}`}>
              <input type="radio" name="pa" checked={pa === k.id} onChange={() => setPa(k.id)} />
              <span>
                <b>{k.label}</b>
                <span>{k.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="form-foot">
        {save.isSuccess && !save.isPending && <span className="ok">Saved</span>}
        {save.isError && <span className="error">{(save.error as Error).message}</span>}
        <Button disabled={!phoneOk || save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</Button>
      </div>
    </form>
  );
}

function PhoneStatusPanel() {
  const me = useMe();
  const status = useQuery({ queryKey: keys.phone, queryFn: api.phoneStatus, refetchInterval: 60_000 });
  const test = useMutation({ mutationFn: (mode: "sms" | "call") => api.phoneTest(me.id, mode) });
  const s = status.data;
  return (
    <section className="panel phone">
      <h2>Phone connector</h2>
      {status.isError ? (
        <p className="muted">
          {isMissing(status.error) ? "Texts and calls are off, so questions stay in the app." : (status.error as Error).message}
        </p>
      ) : !s ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <dl className="phone-grid">
            <dt>Number</dt>
            <dd className="mono">{s.number ?? (s.number_id ? "Configured (number not reachable right now)" : "Not set")}</dd>
            <dt>State</dt>
            <dd>{s.enabled ? "Sending texts and calls" : "Off: questions stay in the app"}</dd>
            {s.prices_usd && (
              <>
                <dt>Prices</dt>
                <dd className="mono">
                  ${s.prices_usd.sms_segment.toFixed(3)}/text, ${s.prices_usd.call_minute.toFixed(3)}/call min
                </dd>
              </>
            )}
            <dt>Spent today</dt>
            <dd>
              <span className="mono">
                ${s.spent_today_usd.toFixed(2)} of ${s.daily_cap_usd.toFixed(2)}
              </span>
              {s.remaining_today_usd !== undefined && <span className="muted"> · ${s.remaining_today_usd.toFixed(2)} left</span>}
              <span className="meter" aria-hidden>
                <span style={{ width: `${Math.min(100, (s.spent_today_usd / Math.max(0.01, s.daily_cap_usd)) * 100)}%` }} />
              </span>
            </dd>
          </dl>
          <div className="option-row">
            <button className="btn btn-sm" onClick={() => test.mutate("sms")} disabled={!me.phone_number || test.isPending}>
              Text me a test
            </button>
            <button className="btn btn-sm" onClick={() => test.mutate("call")} disabled={!me.phone_number || test.isPending}>
              Call me
            </button>
          </div>
          {!me.phone_number && <p className="hint">Add your phone number to try it.</p>}
          {test.isSuccess && <p className="ok">Sent. Check your phone.</p>}
          {test.isError && <p className="error">{(test.error as Error).message}</p>}
        </>
      )}
    </section>
  );
}
