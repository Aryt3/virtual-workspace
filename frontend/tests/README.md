# Frontend regression checks

Run `pnpm dev` in `frontend/`. In another terminal in the same directory, run:

```sh
uv run tests/board.py
uv run tests/calendar.py
uv run tests/execution.py
uv run tests/inspector.py
node --experimental-strip-types --test tests/meetings.test.mjs
```

The Python scripts use Playwright with a fresh context and local sample data (`?mock=1`). They don't need API credentials or a backend. Board, Calendar and Inspector deliberately control pending API promises via Vite's dev modules; use the dev server, not `pnpm preview`, for those three.

`VW_URL` defaults to `http://localhost:5173`. Use installed Edge (`$env:PW_CHANNEL = 'msedge'` in PowerShell) or install the matching Chromium browser with `uv run --no-project --with playwright playwright install chromium`. Use Node 22.12+ for the meeting tests.

These checks exercise the UI contract, including a second attempt for the pricing task. Simulated pause, message delivery and booking requests aren't proof of an agent loop or a completed negotiation.
