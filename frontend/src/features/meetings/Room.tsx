import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, MessagesSquare, Timer } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { firstName, keys, useUsers } from "@/api/hooks";
import type { Channel, ID, Meeting } from "@/api/types";
import { EmptyState, UserAvatar } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMe } from "@/session";
import { roomRows } from "./model";
import { Timeline, TimelineRow } from "./timeline";

export function useRoom(channelId: ID | null | undefined) {
  return useQuery({ queryKey: keys.channel(channelId ?? ""), queryFn: () => api.channel(channelId!), enabled: !!channelId });
}

/** Add a message to an open room's cache unless a live event already did. */
export function addMessage(qc: ReturnType<typeof useQueryClient>, channelId: ID, msg: NonNullable<Channel["messages"]>[number]) {
  qc.setQueryData<Channel>(keys.channel(channelId), (c) => (c && !(c.messages ?? []).some((m) => m.id === msg.id) ? { ...c, messages: [...(c.messages ?? []), msg] } : c));
}

/**
 * A room as a plain chat: the manager, each person's PA (the owner's avatar with a bot badge, "for Mara")
 * and the people themselves. The composer stays pinned; while the manager waits for remarks before a
 * proposal, a countdown sits above it with "Propose now".
 */
export function Room({ channelId, meetings }: { channelId: ID; meetings: Meeting[] }) {
  const me = useMe();
  const qc = useQueryClient();
  const users = useUsers().data ?? [];
  const room = useRoom(channelId);
  const draftKey = ["roomDraft", me.id, channelId];
  const { data: draft } = useQuery<string>({ queryKey: draftKey, queryFn: skipToken, gcTime: Infinity });
  const [text, setText] = useState(draft ?? "");
  const edit = (value: string) => {
    setText(value);
    qc.setQueryData(draftKey, value);
  };
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const post = useMutation({
    mutationFn: (msg: string) => api.postChannelMessage(channelId, msg),
    onSuccess: (msg) => {
      if (msg?.id) addMessage(qc, channelId, msg);
    },
    onError: (_error, message) => {
      if (qc.getQueryData(draftKey) === "") edit(message);
    },
  });
  const waiting = meetings.find((m) => m.discussion);
  const count = room.data?.messages?.length ?? 0;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [count, !!waiting, channelId]);

  if (room.isLoading)
    return (
      <div className="grid content-start gap-4 p-6" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-10 w-2/3" />
        ))}
      </div>
    );
  if (!room.data) return <EmptyState icon={MessagesSquare} title="Could not open this room" description="Check your connection and try again." />;

  const c = room.data;
  const rows = roomRows(c, meetings, users);
  const member = c.participant_ids.includes(me.id);
  const submit = () => {
    const msg = text.trim();
    if (!msg || post.isPending) return;
    following.current = true;
    edit("");
    post.mutate(msg);
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div
        ref={scroll}
        onScroll={({ currentTarget: el }) => { following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}
        className="min-h-16 flex-1 overflow-y-auto px-4 py-3 @lg/detail:px-6"
      >
        {rows.length === 0 ? (
          <p className="type-small py-2 text-muted-foreground">No messages yet.</p>
        ) : (
          <Timeline>
            {rows.map((r) => (
              <TimelineRow key={r.key} row={r} meId={me.id} />
            ))}
          </Timeline>
        )}
        {c.status === "resolved" && c.summary && !c.messages?.[c.messages.length - 1]?.text.includes(c.summary) && (
          <div className="mt-2 rounded-lg border bg-subtle p-3">
            <p className="type-meta text-muted-foreground">Outcome</p>
            <p className="mt-1 text-13 text-foreground-secondary">{c.summary}</p>
          </div>
        )}
      </div>

      {waiting?.discussion && <RemarkWindow meeting={waiting} canAct={member || waiting.organizer_id === me.id} />}

      {c.status !== "open" ? (
        <p className="type-small shrink-0 border-t px-4 py-3 text-muted-foreground @lg/detail:px-6">Room resolved · Read only</p>
      ) : !member ? (
        <p className="shrink-0 border-t px-6 py-3 text-13 text-muted-foreground">Only the people in this room can post here.</p>
      ) : (
        <form
          className="flex shrink-0 items-end gap-2 border-t px-4 py-3 @lg/detail:px-6"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <UserAvatar user={me} size={24} className="mb-1" />
          <Textarea
            rows={1}
            value={text}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!e.repeat) submit();
              }
            }}
            placeholder={waiting ? "Share a time preference…" : `Message the room as ${firstName(me)}`}
            aria-label="Message the room"
            className="max-h-[clamp(2.5rem,15dvh,10rem)] min-h-8 min-w-0 resize-none py-1.5"
          />
          <Button size="icon" aria-label="Send" disabled={!text.trim() || post.isPending}>
            <ArrowUp strokeWidth={1.5} />
          </Button>
        </form>
      )}
      {post.isError && (
        <div role="alert" className="type-small flex shrink-0 items-center gap-2 px-4 pb-2 text-destructive @lg/detail:px-6">
          <span className="min-w-0 flex-1 truncate">Not sent: {post.variables}</span>
          <Button variant="outline" size="sm" onClick={() => {
            if (text === post.variables) edit("");
            post.mutate(post.variables);
          }}>Retry</Button>
        </div>
      )}
    </div>
  );
}

/** Seconds left until `until`, ticking. */
function useSecondsLeft(until: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, (Date.parse(until) - now) / 1000);
}

function RemarkWindow({ meeting, canAct }: { meeting: Meeting; canAct: boolean }) {
  const qc = useQueryClient();
  const users = useUsers().data ?? [];
  const d = meeting.discussion!;
  const left = useSecondsLeft(d.until);
  const go = useMutation({
    mutationFn: () => api.meetingGoAhead(meeting.id),
    onSuccess: (m) => qc.setQueryData<Meeting>(["meeting", m.id], (old) => (old && old.log.length > m.log.length ? old : m)),
  });
  const spoke = d.ready_user_ids.map((id) => users.find((u) => u.id === id)).filter((u) => !!u);
  const quiet = meeting.participant_ids.length - spoke.length;
  return (
    <div className="relative flex shrink-0 items-center gap-2 border-t bg-subtle px-4 py-2.5 @lg/detail:px-6">
      <span className="absolute top-0 left-0 h-0.5 bg-brand transition-[width] duration-300 ease-linear" style={{ width: `${Math.min(100, (left / d.seconds) * 100)}%` }} aria-hidden />
      <Timer className="size-4 shrink-0 text-brand" strokeWidth={1.5} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-13 font-medium">
          {left > 0 ? <>Proposal in <span role="timer" className="font-mono">{Math.ceil(left)}s</span></> : "Awaiting proposal…"}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {spoke.length === 0
            ? "Share your preference before the proposal."
            : `${spoke.map((u) => firstName(u)).join(", ")} weighed in.${quiet > 0 ? ` Waiting for ${quiet} more.` : ""}`}
        </p>
        {go.isError && <p role="alert" className="type-small text-destructive">Could not request a proposal. Try again.</p>}
      </div>
      {canAct && (
        <Button size="sm" variant="outline" disabled={go.isPending || left <= 0} onClick={() => go.mutate()}>
          Propose now
        </Button>
      )}
    </div>
  );
}
