# phone: the AgentPhone connector

When a decision is waiting, the user's assistant can text or call them. Register a channel by
passing `channels=["sms"]` or `["call"]` to `core.decisions.ask_user`. Both channels are gated: the
user needs `phone_number` (E.164), it must be inside their `work_start`..`work_end` in their `timezone`,
and the daily cap must allow it. If any check fails, nothing is sent and the reason is logged. The
decision can always still be answered in the app.

| File | What |
|---|---|
| `client.py` | async `httpx` client: `send_message`, `create_call`, `get_call`, `end_call`, `list_numbers`; `InsufficientBalance` (402), `Conflict` (409), `RateLimited` (429) |
| `service.py` | channels, working-hours gate, cap, reply parsing, webhook event handling |
| `routes.py` | `POST /api/phone/webhook`, `GET /api/phone/status`, `POST /api/phone/test` |
| `models.py` | `phone_spend` (every outbound SMS/call with estimated cost), `phone_sessions` (which decision a conversation/call is about), `phone_webhook_events` (seen `X-Webhook-ID`s) |

## Cost and cap

`DAILY_CAP_USD = 2.00` in `service.py`, counted per UTC day across all users. Estimates: $0.07 per SMS
segment (UK rate; GSM-7 is 160 chars, else 70) and $0.22 per started minute of hosted voice. A call
reserves 3 minutes when it is placed, and that estimate is replaced with the real duration when the
call ends. A watcher ends any call that runs past 150 s. Requests the API rejects are booked at $0.
`GET /api/phone/status` shows `spent_today_usd`, `daily_cap_usd` and `remaining_today_usd`.

## How answers come back

- **SMS**: the question goes out as `Workspace PA: <question> / Reply 1 = accept, 2 = delegate`. A reply
  arrives as an `agent.message` webhook. It is matched to the open question by `conversationId`, or else
  by the sender's number. The latest question per number wins. The reply is parsed: `1`, `two`,
  `accept`, `acc`, `yes`/`no`, or a sentence that names one option. If parsing fails, Claude
  (`settings.model_default`) picks the option. If the reply is still unclear, the user gets one "Sorry,
  reply 1 = …" message. Then `answer_decision(id, answer, via="sms")` runs and a one-line confirmation
  is sent.
- **Call**: hosted mode with a per-call `systemPrompt`. The agent reads the options and confirms with
  "Got it, I will record <option>." The answer is taken from the transcript, either from the
  `agent.call_ended` webhook or from polling `GET /v1/calls/{id}`. The poller runs for every call, so
  **calls also work without a public webhook**. SMS replies do not: they need the webhook.

## Exposing the webhook (local dev)

1. Run the backend: `cd backend && uv run uvicorn app.main:app --port 8000`.
2. Open a tunnel and note the https URL:
   `cloudflared tunnel --url http://localhost:8000` (or `ngrok http 8000`).
3. Register it as the account's master webhook. Each call creates a **new secret**, so save it:
   ```bash
   curl -s -X POST https://api.agentphone.ai/v1/webhooks \
     -H "Authorization: Bearer $AGENTPHONE_API_KEY" -H "Content-Type: application/json" \
     -d '{"url": "https://<tunnel-host>/api/phone/webhook", "contextLimit": 0}'
   ```
   Put the returned `secret` into `.env` as `AGENTPHONE_WEBHOOK_SECRET=...` and restart the backend.
   If the secret is empty, the endpoint accepts unsigned requests and logs a warning. That is for
   local development only.
   To use a webhook for this agent only, without touching the account-wide one, use
   `POST /v1/agents/{agent_id}/webhook` with the same body.
4. Check it: `curl -X POST https://api.agentphone.ai/v1/webhooks/test -H "Authorization: Bearer $AGENTPHONE_API_KEY" -H "Content-Type: application/json" -d '{"from": "+43...", "message": "1"}'`.
   This sends a signed synthetic SMS event. If `from` is a user with an open SMS question, it answers
   that question. Delivery history: `GET /v1/webhooks/deliveries`.
5. Try the real thing: `POST /api/phone/test {"user_id": "...", "mode": "sms"}`. This creates a
   `phone_test` decision with options yes/no. It ignores working hours but still checks the phone
   number and the cap.

The tunnel URL changes every time it restarts, so repeat step 3 each time. The default event list
(`agent.message`, `agent.call_ended`, …) already includes everything this module uses.

## Still manual / known gaps

- **Destinations outside the UK do not work on this account yet.** On 2026-12-18 a call to an
  Austrian mobile failed with `failureReason: "Destination not permitted"`. A test SMS to the same
  number was accepted (`200`, status `sent`) and then failed with "The message couldn't be routed after
  multiple attempts." The docs and the API offer no setting for this. Per the FAQ, "number availability
  and supported outbound destinations are separate". AgentPhone support has to enable Austria (+43)
  for outbound voice and SMS from the UK number. Do not retry until they confirm, because failed
  attempts can still cost money.
- Webhook registration and the secret in `.env` are manual (step 3).
- The cap is an estimate kept on our side. The real balance is in the AgentPhone dashboard or
  `GET /v1/usage`.
- Deduplication on `X-Webhook-ID` is stored in the database, but a delivery is marked as seen
  *before* its background work runs. If the process crashes in between, that event is lost. The
  decision is still answerable in the app.
- Working hours compare only the time of day. Weekends are not excluded.
- The agent's voice mode must stay `hosted`, or calls must keep passing `systemPrompt` (they do). In
  `webhook` voice mode, live voice turns would reach `/api/phone/webhook`, and the endpoint only answers
  them with a polite hang-up.
