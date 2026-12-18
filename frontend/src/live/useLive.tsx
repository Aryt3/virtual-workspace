import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { API_URL, getToken, onTokenChange } from "@/api/client";
import type { LiveEvent } from "@/api/types";
import { mockEnabled, mockSubscribe } from "@/mock";

/*
 * One EventSource for the whole page. Every component calls `useLive(topics, handler)`; the provider keeps the
 * union of all requested topics and opens a single stream on them, reopening when the set changes and
 * reconnecting with backoff when the connection drops.
 *
 * The backend sends each event once per subscriber even when it matches several of our topics, and labels it
 * with whichever topic matched first, so handlers receive every event and filter on `event.data`, not on topic.
 *
 * EventSource cannot set headers, so the login token travels as `?access_token=`; the stream reopens when the
 * user signs in or out. A share link has no login: it mounts its own provider with `url` set to that link's
 * stream, which serves one task and ignores topics.
 */

export type LiveStatus = "connecting" | "live" | "offline";
type Handler = (event: LiveEvent) => void;

interface Registry {
  add(id: number, topics: string[], handler: { current: Handler }): void;
  remove(id: number): void;
  status: LiveStatus;
}

const LiveContext = createContext<Registry | null>(null);
let nextId = 1;

const EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.deleted",
  "project.created",
  "agent_node.upserted",
  "decision.requested",
  "decision.answered",
  "run.updated",
  "run.log",
  "meeting.updated",
  "channel.message",
  "channel.updated",
  "user.created",
  "user.updated",
];

export function LiveProvider({ children, url }: { children: ReactNode; url?: string }) {
  const qc = useQueryClient();
  const token = useSyncExternalStore(onTokenChange, getToken);
  const subs = useRef(new Map<number, { topics: string[]; handler: { current: Handler } }>());
  const [topicKey, setTopicKey] = useState("");
  const [status, setStatus] = useState<LiveStatus>("connecting");

  const recompute = () => {
    const all = new Set<string>();
    for (const s of subs.current.values()) s.topics.forEach((t) => all.add(t));
    setTopicKey([...all].sort().join(","));
  };

  const dispatch = (event: LiveEvent) => {
    for (const s of subs.current.values()) s.handler.current(event);
  };

  useEffect(() => {
    if (!topicKey) return;
    if (mockEnabled()) {
      setStatus("live");
      return mockSubscribe(dispatch);
    }
    let es: EventSource | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let everConnected = false;

    const open = () => {
      setStatus("connecting");
      const auth = token ? `&access_token=${encodeURIComponent(token)}` : "";
      es = new EventSource(url ?? `${API_URL}/api/events/stream?topics=${encodeURIComponent(topicKey)}${auth}`);
      es.onopen = () => {
        setStatus("live");
        // After a drop we may have missed events: refresh once, in place (no loading states).
        if (everConnected) qc.invalidateQueries();
        everConnected = true;
        retry = 0;
      };
      const onMessage = (m: MessageEvent) => {
        try {
          dispatch(JSON.parse(m.data) as LiveEvent);
        } catch {
          /* ignore malformed */
        }
      };
      for (const t of EVENT_TYPES) es.addEventListener(t, onMessage);
      es.onmessage = onMessage;
      es.onerror = () => {
        setStatus("offline");
        // The browser retries by itself unless the stream is CLOSED (HTTP error); then we retry with backoff.
        if (es && es.readyState === EventSource.CLOSED && !closed) {
          es.close();
          timer = setTimeout(open, Math.min(15000, 1000 * 2 ** retry++));
        }
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(timer);
      es?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicKey, token, url]);

  const registry = useMemo<Registry>(
    () => ({
      add(id, topics, handler) {
        subs.current.set(id, { topics, handler });
        recompute();
      },
      remove(id) {
        subs.current.delete(id);
        recompute();
      },
      status,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status],
  );

  return <LiveContext.Provider value={registry}>{children}</LiveContext.Provider>;
}

/** Subscribe to live events on `topics`. `handler` may change every render; the subscription does not. */
export function useLive(topics: (string | null | undefined | false)[], handler: Handler): void {
  const reg = useContext(LiveContext);
  const ref = useRef(handler);
  ref.current = handler;
  const key = topics.filter(Boolean).join(",");
  useEffect(() => {
    if (!reg || !key) return;
    const id = nextId++;
    reg.add(id, key.split(","), ref);
    return () => reg.remove(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reg === null]);
}

export function useLiveStatus(): LiveStatus {
  return useContext(LiveContext)?.status ?? "offline";
}
