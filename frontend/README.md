# Workbench frontend

React + Vite + TypeScript. Talks to `VITE_API_URL` (default `http://localhost:8000`).

```sh
pnpm install
pnpm dev          # http://localhost:5173; VITE_API_URL=http://localhost:8010 pnpm dev --port 5180 for other ports
pnpm build        # typecheck + production build
pnpm typecheck
```

- Add `?mock=1` to any URL to use built-in sample data (board, agent tree, meetings, PA room, phone) without the
  board / execution / pa / phone backends. `?mock=0` turns it off. All of it lives in `src/mock/`; to remove it,
  delete that folder and the two `../mock` imports in `src/api/client.ts` and `src/live/useLive.tsx`
  (plus the startup line in `src/main.tsx` and the flag uses in `App.tsx` / `TaskView.tsx`).
- API types mirror `docs/CONTRACT.md` in `src/api/types.ts`; every endpoint is in `src/api/client.ts`.
- Live updates: one `EventSource` for the page, managed by `LiveProvider`; components call
  `useLive(topics, handler)` (`src/live/useLive.tsx`).
- A module that is not running (404) shows an empty state instead of an error.
