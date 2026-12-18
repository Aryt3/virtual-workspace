import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, isMissing } from "../api/client";
import { keys, useUserMap, useUsers } from "../api/hooks";
import type { Channel, ChannelMessage, ID, Meeting, MeetingLogEntry, MeetingMode, User } from "../api/types";
import { Avatar, clock, Empty, firstName, QueryState, scrollToEnd, slot, Status, timeAgo } from "../components/ui";
import { useLive } from "../live/useLive";
import { useCurrentProject, useMe } from "../session";

type Selection = { kind: "meeting"; id: ID } | { kind: "channel"; id: ID } | null;

export function MeetingsPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { project } = useCurrentProject();
  const pid = project?.id;
  const meetings = useQuery({ queryKey: keys.meetings(pid), queryFn: () => api.meetings(pid) });
  const channels = useQuery({ queryKey: keys.channels(me.id), queryFn: () => api.channels({ user_id: me.id }) });
  const [sel, setSel] = useState<Selection>(null);
  const [formOpen, setFormOpen] = useState(false);

  useLive([`user:${me.id}`, pid && `project:${pid}`], (e) => {
    if (e.type === "meeting.updated") {
      const m = e.data;
      // The list is the project's meetings (or all of them with no project); the user topic also brings others.
      if (pid && m.project_id !== pid) return;
      qc.setQueryData<Meeting[]>(keys.meetings(pid), (l) => (l ? upsert(l, m, true) : l));
      // The temporary manager writes to the project manager's memory when it finishes.
      if ((m.status === "scheduled" || m.status === "failed") && m.summary && m.project_id)
        qc.invalidateQueries({ queryKey: keys.memory(m.project_id) });
    }
    if (e.type === "channel.updated") {
      qc.setQueryData<Channel[]>(keys.channels(me.id), (l) =>
        l && e.data.participant_ids.includes(me.id) ? upsert(l, e.data, true) : l,
      );
      qc.setQueryData<Channel>(keys.channel(e.data.id), (c) => (c ? { ...c, ...e.data, messages: c.messages } : c));
      if (e.data.status === "resolved" && e.data.project_id) qc.invalidateQueries({ queryKey: keys.memory(e.data.project_id) });
    }
    if (e.type === "channel.message") {
      // Only the open room holds messages; the list (and its events) carry channel fields alone.
      qc.setQueryData<Channel>(keys.channel(e.data.channel_id), (c) =>
        c && !(c.messages ?? []).some((m) => m.id === e.data.id) ? { ...c, messages: [...(c.messages ?? []), e.data] } : c,
      );
    }
  });

  const mList = meetings.data ?? [];
  const linked = new Set(mList.map((m) => m.channel_id).filter(Boolean));
  const rooms = (channels.data ?? []).filter((c) => !linked.has(c.id));
  const current = sel ?? (mList[0] ? { kind: "meeting" as const, id: mList[0].id } : rooms[0] ? { kind: "channel" as const, id: rooms[0].id } : null);

  return (
    <div className="meetings">
      <div className="meet-list">
        <div className="page-head compact">
          <h1>Meetings</h1>
          <div className="page-actions">
            <button className="btn btn-primary" onClick={() => setFormOpen((o) => !o)} aria-expanded={formOpen}>
              {formOpen ? "Close form" : "Request a meeting"}
            </button>
          </div>
        </div>
        {formOpen && (
          <MeetingForm
            projectId={pid}
            onCreated={(m) => {
              setFormOpen(false);
              qc.setQueryData<Meeting[]>(keys.meetings(pid), (l = []) => upsert(l, m, true));
              if (m.channel_id) qc.invalidateQueries({ queryKey: keys.channels(me.id) });
              setSel({ kind: "meeting", id: m.id });
            }}
          />
        )}
        {meetings.isError ? (
          <QueryState error={meetings.error} module="pa" what="meetings" />
        ) : (
          <ul className="meet-items">
            {mList.map((m) => (
              <li key={m.id}>
                <button
                  className={`meet-item${current?.kind === "meeting" && current.id === m.id ? " active" : ""}`}
                  onClick={() => setSel({ kind: "meeting", id: m.id })}
                >
                  <span className="meet-title">{m.title}</span>
                  <span className="meet-row">
                    <Status status={m.status} />
                    <span className={`mode-tag mode-${m.mode ?? "brokered"}`}>{m.mode === "channel" ? "Room" : "Brokered"}</span>
                  </span>
                  <span className="meet-slot">{slot(m.slot_start, m.slot_end)}</span>
                </button>
              </li>
            ))}
            {mList.length === 0 && !meetings.isLoading && <li className="side-empty">No meetings yet.</li>}
          </ul>
        )}
        {rooms.length > 0 && (
          <>
            <h2 className="list-h">PA rooms</h2>
            <ul className="meet-items">
              {rooms.map((c) => (
                <li key={c.id}>
                  <button
                    className={`meet-item${current?.kind === "channel" && current.id === c.id ? " active" : ""}`}
                    onClick={() => setSel({ kind: "channel", id: c.id })}
                  >
                    <span className="meet-title">{c.title}</span>
                    <span className="meet-row">
                      <Status status={c.status} />
                      <span className="muted">{c.topic}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="meet-detail">
        {current?.kind === "meeting" ? (
          (() => {
            const m = mList.find((x) => x.id === current.id);
            return m ? <MeetingDetail meeting={m} /> : null;
          })()
        ) : current?.kind === "channel" ? (
          <ChannelView channelId={current.id} />
        ) : (
          !meetings.isError && <Empty title="Nothing scheduled">Request a meeting and the manager will collect free slots from each person's PA.</Empty>
        )}
      </div>

      <div className="meet-side">
        <PaChat projectId={pid} />
        <ManagerMemory projectId={pid} />
      </div>
    </div>
  );
}

function upsert<T extends { id: ID }>(list: T[], item: T, front = false): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) return list.map((x) => (x.id === item.id ? item : x));
  return front ? [item, ...list] : [...list, item];
}

// ---- request form -------------------------------------------------------------

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function MeetingForm({ projectId, onCreated }: { projectId?: ID; onCreated: (m: Meeting) => void }) {
  const me = useMe();
  const users = useUsers();
  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState(30);
  const [ids, setIds] = useState<ID[]>([me.id]);
  const [mode, setMode] = useState<MeetingMode>("brokered");
  const [start, setStart] = useState(() => toLocalInput(new Date(Date.now() + 3600_000)));
  const [end, setEnd] = useState(() => toLocalInput(new Date(Date.now() + 5 * 86400_000)));
  const create = useMutation({
    mutationFn: () =>
      api.requestMeeting({
        title,
        duration_minutes: duration,
        participant_ids: ids,
        window_start: new Date(start).toISOString(),
        window_end: new Date(end).toISOString(),
        project_id: projectId,
        mode,
      }),
    onSuccess: onCreated,
  });
  return (
    <form
      className="meet-form panel"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <label className="field">
        <span>Title</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Checkout review with the client" />
      </label>
      <div className="field-row">
        <label className="field">
          <span>Length</span>
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {[15, 20, 30, 45, 60, 90].map((n) => (
              <option key={n} value={n}>
                {n} min
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Earliest</span>
          <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label className="field">
          <span>Latest</span>
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
        </label>
      </div>
      <fieldset className="field">
        <legend>Who</legend>
        <div className="people-pick">
          {(users.data ?? []).map((u) => (
            <label key={u.id} className={`person-chip${ids.includes(u.id) ? " on" : ""}`}>
              <input
                type="checkbox"
                checked={ids.includes(u.id)}
                onChange={(e) => setIds((cur) => (e.target.checked ? [...cur, u.id] : cur.filter((x) => x !== u.id)))}
              />
              <Avatar user={u} size={18} />
              {firstName(u)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>How the PAs coordinate</legend>
        <label className={`mode-choice${mode === "brokered" ? " on" : ""}`}>
          <input type="radio" name="mode" checked={mode === "brokered"} onChange={() => setMode("brokered")} />
          <span>
            <b>Brokered</b>
            <span>The manager asks each PA privately; PAs never see each other.</span>
          </span>
        </label>
        <label className={`mode-choice${mode === "channel" ? " on" : ""}`}>
          <input type="radio" name="mode" checked={mode === "channel"} onChange={() => setMode("channel")} />
          <span>
            <b>Room</b>
            <span>Everyone's PA talks in one room with the manager; people can read and join in.</span>
          </span>
        </label>
      </fieldset>
      {create.isError && <p className="error">{(create.error as Error).message}</p>}
      <button className="btn btn-primary" disabled={!title.trim() || ids.length === 0 || create.isPending}>
        {create.isPending ? "Asking PAs…" : "Find a time"}
      </button>
    </form>
  );
}

// ---- brokered transcript --------------------------------------------------------

/** Which person a log entry concerns (the PA end of it), or null for broadcasts. */
function partyOf(e: MeetingLogEntry, users: User[]): ID | null {
  const other = isManager(e.from) ? e.to : e.from;
  const raw = other.replace(/^pa[:_-]?/i, "").trim();
  const hit =
    users.find((u) => u.id === raw) ??
    users.find((u) => raw.toLowerCase().includes(u.name.toLowerCase())) ??
    users.find((u) => raw.toLowerCase().includes(firstName(u).toLowerCase()));
  return hit?.id ?? null;
}
const isManager = (s: string) => /manager/i.test(s);
/** The temporary manager addresses its requests, proposals and confirmations to "All PAs". */
const toAllPas = (e: MeetingLogEntry) => isManager(e.from) && /all pas/i.test(e.to);
const MANAGER_VERB: Record<string, string> = {
  request: "Manager asks",
  proposal: "Manager proposes",
  confirm: "Manager confirms",
  note: "Manager notes",
};

function MeetingDetail({ meeting: m }: { meeting: Meeting }) {
  const users = useUsers().data ?? [];
  const byId = new Map(users.map((u) => [u.id, u]));
  if (m.mode === "channel" && m.channel_id) {
    return (
      <div className="detail">
        <MeetingHead meeting={m} byId={byId} />
        <ChannelView channelId={m.channel_id} embedded />
      </div>
    );
  }
  const lanes = new Map<ID, MeetingLogEntry[]>(m.participant_ids.map((id) => [id, []]));
  const broadcast: MeetingLogEntry[] = [];
  for (const e of m.log) {
    if (toAllPas(e)) {
      // Every PA receives it: show it in each lane, in order with that PA's replies.
      for (const lane of lanes.values()) lane.push(e);
      continue;
    }
    const p = partyOf(e, users);
    if (p && lanes.has(p)) lanes.get(p)!.push(e);
    else broadcast.push(e);
  }
  return (
    <div className="detail">
      <MeetingHead meeting={m} byId={byId} />
      <div className="broker">
        <div className="broker-manager">
          <ManagerMark />
          <div>
            <b>Scheduling manager</b>
            <span>Has no calendar access. It only asks PAs and only ever receives free time ranges.</span>
          </div>
        </div>
        <div className="lanes" style={{ gridTemplateColumns: `repeat(${Math.max(1, lanes.size)}, minmax(170px, 1fr))` }}>
          {[...lanes.entries()].map(([uid, entries]) => {
            const u = byId.get(uid);
            return (
              <div className="lane" key={uid}>
                <ol className="lane-log">
                  {entries.map((e, i) => {
                    const fromManager = isManager(e.from);
                    return (
                      <li key={i} className={fromManager ? "from-manager" : "from-pa"}>
                        <span className="lane-dir">
                          {fromManager ? (MANAGER_VERB[e.kind ?? ""] ?? "Manager") : `${firstName(u)}'s PA replies`}
                        </span>
                        <p>{e.text}</p>
                        <time>{clock(e.at)}</time>
                      </li>
                    );
                  })}
                  {entries.length === 0 && <li className="lane-wait">Not contacted yet</li>}
                </ol>
                <div className="lane-pa">
                  <Avatar user={u} size={26} pa />
                  <div>
                    <b>{u ? `${firstName(u)}'s PA` : "PA"}</b>
                    <span>{u?.pa_kind ?? "builtin"} assistant</span>
                  </div>
                </div>
                <div className="lane-wall">
                  <LockGlyph />
                  <span>{u ? `${firstName(u)}'s calendar` : "Calendar"}: event names, people and places stay here</span>
                </div>
              </div>
            );
          })}
        </div>
        {broadcast.length > 0 && (
          <ol className="broadcast">
            {broadcast.map((e, i) => (
              <li key={i}>
                <ManagerMark small />
                <p>
                  {/project manager/i.test(e.to) && <b>Note for the project manager: </b>}
                  {e.text}
                </p>
                <time>{clock(e.at)}</time>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function MeetingHead({ meeting: m, byId }: { meeting: Meeting; byId: Map<ID, User> }) {
  return (
    <div className="detail-head">
      <div>
        <h2>{m.title}</h2>
        <div className="detail-meta">
          <Status status={m.status} />
          <span className={m.slot_start ? "slot-set" : "muted"}>{slot(m.slot_start, m.slot_end)}</span>
        </div>
      </div>
      <div className="avatars">
        {m.participant_ids.map((id) => (
          <Avatar key={id} user={byId.get(id)} size={26} />
        ))}
      </div>
    </div>
  );
}

function ManagerMark({ small }: { small?: boolean }) {
  const s = small ? 20 : 30;
  return (
    <span className="manager-mark" style={{ width: s, height: s }} aria-hidden>
      <svg width={s * 0.55} height={s * 0.55} viewBox="0 0 10 10">
        <path d="M5 0.8l4.2 8.4H0.8z" fill="currentColor" />
      </svg>
    </span>
  );
}

function LockGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="currentColor" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

// ---- shared PA room -------------------------------------------------------------

function ChannelView({ channelId, embedded }: { channelId: ID; embedded?: boolean }) {
  const me = useMe();
  const users = useUserMap();
  const qc = useQueryClient();
  const ch = useQuery({ queryKey: keys.channel(channelId), queryFn: () => api.channel(channelId) });
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const post = useMutation({
    mutationFn: () => api.postChannelMessage(channelId, text.trim()),
    onSuccess: (msg) => {
      setText("");
      if (msg && typeof msg === "object" && "id" in msg)
        qc.setQueryData<Channel>(keys.channel(channelId), (c) =>
          c && !(c.messages ?? []).some((m) => m.id === msg.id) ? { ...c, messages: [...(c.messages ?? []), msg] } : c,
        );
    },
  });
  const count = ch.data?.messages?.length ?? 0;
  useEffect(() => {
    scrollToEnd(end.current);
  }, [count]);

  if (ch.isLoading || ch.isError || !ch.data)
    return <QueryState error={ch.error} loading={ch.isLoading} module="pa" what="PA rooms" />;
  const c = ch.data;
  const messages = c.messages ?? [];
  return (
    <div className={`room${embedded ? " room-embedded" : ""}`}>
      {!embedded && (
        <div className="detail-head">
          <div>
            <h2>{c.title}</h2>
            <div className="detail-meta">
              <Status status={c.status} />
            </div>
          </div>
          <div className="avatars">
            {c.participant_ids.map((id) => (
              <Avatar key={id} user={users.get(id)} size={26} />
            ))}
          </div>
        </div>
      )}
      {c.topic && <p className="room-topic">{c.topic}</p>}
      <div className="room-legend" aria-label="Who is who">
        <span><ManagerMark small /> Manager</span>
        <span><span className="legend-pa" /> A person's PA, speaking for them</span>
        <span><span className="legend-human" /> A person</span>
      </div>
      <ol className="room-log">
        {messages.map((m, i) => (
          <RoomMessage key={m.id} m={m} prev={messages[i - 1]} users={users} meId={me.id} />
        ))}
        {messages.length === 0 && <li className="muted">The manager will open the conversation.</li>}
        <div ref={end} />
      </ol>
      {c.status === "resolved" && c.summary && c.summary !== messages[messages.length - 1]?.text && (
        // A room opened for one meeting already ends with the manager's summary as a message.
        <p className="room-summary">{c.summary}</p>
      )}
      {c.status === "open" && (
        <form
          className="composer room-composer"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) post.mutate();
          }}
        >
          <Avatar user={me} size={26} />
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Write as ${firstName(me)} (your PA and the manager read this)`} aria-label="Message" />
          <button className="btn btn-primary" disabled={!text.trim() || post.isPending}>
            Send
          </button>
        </form>
      )}
      {post.isError && <p className="error">{(post.error as Error).message}</p>}
    </div>
  );
}

function RoomMessage({ m, prev, users, meId }: { m: ChannelMessage; prev?: ChannelMessage; users: Map<ID, User>; meId: ID }) {
  const u = m.from_user_id ? users.get(m.from_user_id) : undefined;
  const grouped = prev && prev.from_kind === m.from_kind && prev.from_user_id === m.from_user_id;
  const mine = m.from_kind === "human" && m.from_user_id === meId;
  return (
    <li className={`msg msg-${m.from_kind}${mine ? " msg-mine" : ""}${grouped ? " msg-grouped" : ""}`}>
      <div className="msg-avatar">
        {!grouped && (m.from_kind === "manager" ? <ManagerMark /> : <Avatar user={u} size={30} pa={m.from_kind === "pa"} />)}
      </div>
      <div className="msg-body">
        {!grouped && (
          <div className="msg-who">
            {m.from_kind === "manager" && <b>Manager</b>}
            {m.from_kind === "pa" && (
              <>
                <b>{firstName(u)}'s PA</b>
                <span className="msg-for">speaking for {u?.name ?? "a teammate"}</span>
              </>
            )}
            {m.from_kind === "human" && (
              <>
                <b>{mine ? "You" : (u?.name ?? "Someone")}</b>
                <span className="msg-for">in person</span>
              </>
            )}
            <time dateTime={m.at}>{clock(m.at)}</time>
          </div>
        )}
        <p>{m.text}</p>
      </div>
    </li>
  );
}

// ---- my PA + manager memory ---------------------------------------------------------

function PaChat({ projectId }: { projectId?: ID }) {
  const me = useMe();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [log, setLog] = useState<{ who: "me" | "pa"; text: string }[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const send = useMutation({
    mutationFn: (msg: string) => api.paChat(msg, projectId),
    onMutate: (msg) => setLog((l) => [...l, { who: "me", text: msg }]),
    onSuccess: (r) => {
      setLog((l) => [...l, { who: "pa", text: r.reply }]);
      // The PA may have started meetings; their live events arrive too, this just makes sure the list has them.
      if (r.meeting_ids?.length) {
        qc.invalidateQueries({ queryKey: keys.meetings(projectId) });
        qc.invalidateQueries({ queryKey: keys.channels(me.id) });
      }
    },
  });
  useEffect(() => {
    scrollToEnd(end.current);
  }, [log.length]);
  const unavailable = send.isError && isMissing(send.error);
  return (
    <section className="panel pa-chat">
      <div className="panel-head">
        <Avatar user={me} size={22} pa />
        <h2>My PA</h2>
        <span className="muted">{me.pa_kind}</span>
      </div>
      <ol className="pa-log">
        {log.length === 0 && <li className="muted">Ask about your free time, or ask it to set up a meeting.</li>}
        {log.map((l, i) => (
          <li key={i} className={`pa-${l.who}`}>
            {l.text}
          </li>
        ))}
        {send.isPending && <li className="pa-pa pa-typing">Thinking…</li>}
        <div ref={end} />
      </ol>
      {unavailable ? (
        <p className="muted">Your PA isn't available on this backend (pa module not running).</p>
      ) : (
        send.isError && <p className="error">{(send.error as Error).message}</p>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            send.mutate(text.trim());
            setText("");
          }
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="When am I free tomorrow?" aria-label="Message your PA" />
        <button className="btn" disabled={!text.trim() || send.isPending}>
          Send
        </button>
      </form>
    </section>
  );
}

function ManagerMemory({ projectId }: { projectId?: ID }) {
  const mem = useQuery({ queryKey: keys.memory(projectId ?? ""), queryFn: () => api.memory(projectId!), enabled: !!projectId });
  return (
    <section className="panel memory">
      <div className="panel-head">
        <ManagerMark small />
        <h2>What the manager remembers</h2>
      </div>
      {!projectId ? (
        <p className="muted">Pick a project to see its manager's memory.</p>
      ) : mem.isError ? (
        <p className="muted">{isMissing(mem.error) ? "Memory isn't available on this backend." : (mem.error as Error).message}</p>
      ) : (
        <ul className="memory-list">
          {(mem.data ?? []).map((m) => (
            <li key={m.id}>
              <span className="memory-kind">{m.kind}</span>
              <p>{m.text}</p>
              <time>{timeAgo(m.created_at)}</time>
            </li>
          ))}
          {mem.data?.length === 0 && <li className="muted">Nothing yet. The manager writes here as it learns about the client and team.</li>}
        </ul>
      )}
    </section>
  );
}
