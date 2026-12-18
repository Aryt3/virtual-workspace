import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, isMissing } from "../api/client";
import { keys, useUsers } from "../api/hooks";
import type { UserIn } from "../api/types";
import { Avatar } from "../components/ui";
import { useSession } from "../session";

// Used when POST /api/dev/seed is not available on this backend.
const SAMPLE_TEAM: UserIn[] = [
  { name: "Mara Lindqvist", email: "mara@studio.test", expertise: ["frontend", "react", "accessibility"] },
  { name: "Tomasz Wierzbicki", email: "tomasz@studio.test", expertise: ["python", "backend", "postgres"] },
  { name: "Aiko Brandt", email: "aiko@studio.test", expertise: ["devops", "docker", "payments"], timezone: "Europe/London" },
  { name: "Jonas Feld", email: "jonas@studio.test", expertise: ["product", "qa", "client"] },
];

export function WhoAreYou() {
  const users = useUsers();
  const { signIn } = useSession();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");

  const seed = useMutation({
    mutationFn: async () => {
      try {
        await api.seed(); // board: users, a project and its tasks
      } catch (e) {
        if (!isMissing(e)) throw e;
        for (const u of SAMPLE_TEAM) await api.createUser(u);
      }
      try {
        await api.seedCalendars(); // pa: a believable calendar for each of them
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    },
    onSuccess: () => qc.invalidateQueries(),
  });

  const create = useMutation({
    mutationFn: () => api.createUser({ name: name.trim(), email: email.trim() }),
    onSuccess: (u) => {
      qc.invalidateQueries({ queryKey: keys.users });
      pick(u.id);
    },
  });

  const pick = (id: string) => {
    signIn(id);
    nav("/");
  };

  const list = users.data ?? [];

  return (
    <div className="who">
      <div className="who-panel">
        <h1>Who's working?</h1>
        <p className="who-lede">Pick yourself to see your board, your agents and what's waiting on you.</p>

        {users.isError ? (
          <p className="error">{(users.error as Error).message}</p>
        ) : list.length > 0 ? (
          <ul className="who-list">
            {list.map((u) => (
              <li key={u.id}>
                <button onClick={() => pick(u.id)}>
                  <Avatar user={u} size={40} />
                  <span className="who-name">{u.name}</span>
                  <span className="who-tags">{u.expertise.join(", ") || "No expertise set"}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          !users.isLoading && (
            <div className="who-empty">
              <p>There's nobody here yet. Add a sample team of four to get started.</p>
              <button className="btn btn-primary" onClick={() => seed.mutate()} disabled={seed.isPending}>
                {seed.isPending ? "Adding team…" : "Add sample team"}
              </button>
              {seed.isError && <p className="error">{(seed.error as Error).message}</p>}
            </div>
          )
        )}

        <form
          className="who-new"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <span className="who-new-label">Not listed?</span>
          <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} required aria-label="Name" />
          <input placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Email" />
          <button className="btn" disabled={create.isPending}>
            Join
          </button>
          {create.isError && <p className="error">{(create.error as Error).message}</p>}
        </form>
      </div>
    </div>
  );
}
