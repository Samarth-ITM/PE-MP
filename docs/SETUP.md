# Setup and integration guide

Lightweight reliability monitoring system for n8n and Zapier workflows, implemented per [docs/CORE_PRD.md](CORE_PRD.md).

## Project Status

Backend, n8n/Zapier webhook integrations, Gemini explanations with a built-in fallback, Telegram alerts and "Fixed" messages, n8n retries, and the React dashboard are implemented. They are covered by automated tests and were verified end to end against live n8n Cloud, Zapier, Gemini and Telegram (December 2026). Zapier runs cannot be retried from outside, so Zapier problems are never retried automatically.

## Quick Start (local demo)

You need **Node.js 22.5 or newer**, and **ngrok** only if your n8n or Zapier runs in the cloud.

1. Once: `cp backend/.env.example backend/.env`, then fill in `backend/.env` (each line is explained there). Gemini and Telegram keys can instead be pasted on the dashboard's **API keys** page.
2. Start everything from the project folder:
   ```bash
   ./start.sh
   ```
   It prints `ready:` for each part and finally `Ready. Open the dashboard: http://localhost:5173`. Use `./start.sh --local` to skip the public tunnel.
3. Open http://localhost:5173 and go to **Setup**: every item should show a check mark.
4. Stop everything:
   ```bash
   ./stop.sh
   ```
   It finishes with `All stopped: ports 3000, 3001, 4040 and 5173 are free; no public tunnel is running.`

| Part | Address | Who can reach it |
| --- | --- | --- |
| Monitor (API + webhooks) | `http://127.0.0.1:3000` | this computer only |
| Dashboard | `http://localhost:5173` | sign-in required (owner account) |
| Webhook-only proxy | `127.0.0.1:3001` | the tunnel; answers only `POST /webhooks/n8n` and `POST /webhooks/zapier` |
| ngrok tunnel | `https://<NGROK_DOMAIN>` | the internet, webhooks only; inspector on `127.0.0.1:4040` |

Logs are written to `.run/` (`backend.log`, `frontend.log`, `proxy.log`, `ngrok.log`). Settings in `backend/.env` are read at start: run `./stop.sh` then `./start.sh` after changing it. Keys saved on the **API keys** page take effect immediately and override `.env`; removing them there goes back to `.env`. They are encrypted with `backend/data/.monitor-key` (created automatically, owner-only, never commit it).

**Access control:** the dashboard and `/api/*` need a signed-in account. The first visitor creates the owner account; later sign-ups are closed unless `ALLOW_SIGNUP=true`. Passwords are stored as scrypt hashes and sessions as SHA-256 hashes in SQLite. AI agents read issues with a read-only token from **API keys** (`GET /api/agent/issues.md`). Only the two webhook routes are exposed through the tunnel.

## Backend Setup & Run (Local)

Prerequisites: Node.js 22+ (tested on v26.8.2) and npm.

1. Install dependencies:
   ```bash
   cd backend
   npm install
   ```
2. Configure environment variables (`cp .env.example .env` boots cleanly in offline mode; set `N8N_WEBHOOK_SECRET` and `ZAPIER_WEBHOOK_SECRET` before sending webhooks):
   ```bash
   cp .env.example .env
   ```
3. Build and run tests:
   ```bash
   npm test
   ```
4. Build and start the server:
   ```bash
   npm run build
   npm start
   ```
5. Verify the health endpoint:
   ```bash
   curl http://localhost:3000/health?details=true
   ```

## n8n Integration (`POST /webhooks/n8n`)

### Mechanism
n8n reports workflow execution events using an **HTTP Request** node (typically inside an n8n **Error Trigger** workflow for failures, or at the end of a workflow for completed/running statuses) sending JSON via `POST` to `/webhooks/n8n`. Use HTTPS outside local development.

### Authentication Setup
1. Set `N8N_WEBHOOK_SECRET=<your-strong-secret>` in `backend/.env`.
2. In n8n, create a **Header Auth** credential (or custom header) sending either:
   - `x-webhook-secret: <your-strong-secret>`, or
   - `Authorization: Bearer <your-strong-secret>`
3. Requests without a configured server secret fail closed (`503`); missing or mismatched credentials return `401`.

### n8n Workflow Configuration Steps
1. Create or open an n8n **Error Workflow** starting with an **Error Trigger** node (see [n8n-error-handler-meta-workflow.json](../deliverables/workflows/n8n-error-handler-meta-workflow.json)).
2. For monitored workflows that report `success` runs directly, capture the start time right after the trigger using a **Set (`Edit Fields`)** node (`executionStartedAt = {{ $now.toISO() }}`) and pass both timestamps from the final **HTTP Request** node (`startedAt: $('Capture Start Time').first().json.executionStartedAt`, `stoppedAt: $now.toISO()`, see [n8n-monitored-workflow.json](../deliverables/workflows/n8n-monitored-workflow.json)).
3. Configure the **HTTP Request** node:
   - **Method:** `POST`
   - **URL:** `<MONITOR_BASE_URL>/webhooks/n8n`
   - **Authentication:** Header Auth using your `N8N_WEBHOOK_SECRET`
   - **Body Content Type:** JSON
4. Map n8n expressions into either the nested `workflow`/`execution` format or the flat format below:
   - **Error Trigger failures:** Map `execution.startedAt` from `$json.execution?.startedAt` and `execution.stoppedAt` from `$json.execution?.stoppedAt ?? null` (do **not** substitute `$now.toISO()` for both fields, which hides real run duration). Note: if a failure occurs inside a trigger node before n8n saves an execution row, `execution.startedAt` may be absent; `/webhooks/n8n` explicitly rejects missing/invalid `startedAt` with `400 BAD_REQUEST` instead of fabricating a timestamp, and leaves `durationMs` as `null` when `stoppedAt` is omitted.

### Expected Event Fields
- **Required:**
  - `workflow.id` or `workflowId` (string or number)
  - `workflow.name` or `workflowName` (non-empty string)
  - `execution.id` or `executionId` (string or number, unique per n8n execution)
  - `execution.status` or `status` (`success`/`succeeded`/`ok` -> `SUCCESS`, `error`/`failed`/`crashed` -> `FAILED`, `running`/`new`/`waiting` -> `RUNNING`, `delayed` -> `DELAYED`)
  - `execution.startedAt` or `startedAt` (ISO-8601 timestamp)
- **Optional:**
  - `execution.stoppedAt` / `execution.completedAt` / `completedAt` (ISO-8601 timestamp)
  - `execution.durationMs` / `durationMs` or `durationSeconds` (non-negative number)
  - `execution.error.message` / `errorMessage` (string; sanitized before persistence)
  - Failed step name: `execution.lastNodeExecuted`, `execution.error.node.name`, `failedStep`, or `failedNode` (shown in the dashboard and alert)
  - `errorCategory`, `ownerName`, `notificationDestination`

### Safe Local Test Procedure
Start the backend with a synthetic local secret:
```bash
cd backend
N8N_WEBHOOK_SECRET=local-test-secret npm start
```
Send a synthetic failure event:
```bash
curl -s -X POST http://localhost:3000/webhooks/n8n \
  -H "Content-Type: application/json" \
  -H "x-webhook-secret: local-test-secret" \
  -d '{
    "workflow": { "id": "wf-101", "name": "Attendance Sync" },
    "execution": {
      "id": "exec-9001",
      "status": "error",
      "startedAt": "2026-01-01T10:00:00.000Z",
      "stoppedAt": "2026-01-01T10:00:04.000Z",
      "error": { "message": "HTTP 503 service unavailable" }
    }
  }'
```
Expected: HTTP `201` with `accepted: true` and `failureIncidentSeverity: "DEGRADED"`. Re-sending the exact payload returns HTTP `200` with `duplicate: true`. Sending a wrong secret returns HTTP `401`.

## Zapier Integration (`POST /webhooks/zapier`)

### Mechanism
Zapier reports workflow execution events using **Webhooks by Zapier** (`POST` / **Custom Request** with JSON) at the end of a Zap for completed/running executions, or via a **Zapier Manager ("New Zap Error")** Zap that posts failure events to `/webhooks/zapier`. Use HTTPS outside local development.

### Authentication Setup
1. Set `ZAPIER_WEBHOOK_SECRET=<your-strong-secret>` in `backend/.env`.
2. In the **Webhooks by Zapier** action's **Headers** section, add either:
   - `x-webhook-secret`: `<your-strong-secret>`, or
   - `Authorization`: `Bearer <your-strong-secret>`
3. Requests without a configured server secret fail closed (`503`); missing or mismatched credentials return `401`.

### Zapier Configuration Steps
1. For failures, create a Zap triggered by **Zapier Manager -> New Zap Error** (or add a **Webhooks by Zapier -> Custom Request** step in your Zap for `success` / completion events).
2. Configure the webhook action:
   - **Method:** `POST`
   - **URL:** `<MONITOR_BASE_URL>/webhooks/zapier`
   - **Data Pass-Through / Payload Type:** `json`
   - **Headers:** `Content-Type: application/json` and `x-webhook-secret` (or `Authorization: Bearer`) set to `ZAPIER_WEBHOOK_SECRET`
3. Map the Zapier fields into either the nested (`zap` / `attempt`) or flat (camelCase or snake_case) JSON payload below.

### Expected Event Fields
- **Required:**
  - `zap.id` / `zapId` / `zap_id` / `workflowId` (string or number)
  - `zap.name` / `zap.title` / `zapName` / `zap_name` / `zapTitle` / `workflowName` (non-empty string)
  - `attempt.id` / `run.id` / `executionId` / `execution_id` / `attemptId` / `attempt_id` / `runId` (string or number, unique per Zap run)
  - `attempt.status` / `status` (`success`/`succeeded`/`ok`/`completed` -> `SUCCESS`, `error`/`failed`/`halted`/`stopped` -> `FAILED`, `running`/`pending`/`waiting`/`playing` -> `RUNNING`, `delayed` -> `DELAYED`)
  - `attempt.startedAt` / `startedAt` / `started_at` (ISO-8601 timestamp)
- **Optional:**
  - `attempt.completedAt` / `completedAt` / `completed_at` / `endedAt` / `halted_at` (ISO-8601 timestamp)
  - `durationMs` / `duration_ms` or `durationSeconds` / `duration_seconds` (non-negative number)
  - `error.message` / `errorMessage` / `error_message` (string; sanitized before persistence)
  - Failed step name: `failedStep` / `failed_step` / `stepTitle` / `step.title`
  - `errorCategory` / `error_category`, `ownerName` / `owner_name`, `notificationDestination` / `notification_destination`

### Safe Local Test Procedure
Start the backend with a synthetic local secret:
```bash
cd backend
ZAPIER_WEBHOOK_SECRET=local-zapier-test-secret npm start
```
Send a synthetic Zapier failure event:
```bash
curl -s -X POST http://localhost:3000/webhooks/zapier \
  -H "Content-Type: application/json" \
  -H "x-webhook-secret: local-zapier-test-secret" \
  -d '{
    "zap": { "id": "zap-201", "title": "CRM Lead Sync" },
    "attempt": {
      "id": "attempt-5001",
      "status": "halted",
      "startedAt": "2026-01-01T11:00:00.000Z",
      "completedAt": "2026-01-01T11:00:03.000Z"
    },
    "error": { "message": "HTTP 503 service unavailable" }
  }'
```
Expected: HTTP `201` with `accepted: true`, `sourcePlatform: "zapier"`, and `failureIncidentSeverity: "DEGRADED"`. Re-sending the exact payload returns HTTP `200` with `duplicate: true`. Sending an invalid secret returns HTTP `401`.

## AI Error Summaries & Telegram Notifications

### Required Environment Variables
- **AI summarization (`backend/.env`):**
  - `AI_PROVIDER`: `disabled` (default), `openai-compatible`, or `gemini`
  - `AI_MODEL`: model identifier (e.g., `gpt-4o-mini` or `gemini-2.5-flash`)
  - `AI_ENDPOINT`: optional HTTPS endpoint override (uses HTTPS except `localhost`/`127.0.0.1` for local tests)
  - `AI_API_KEY`: provider API key (never committed or logged)
  - `AI_TIMEOUT_MS`: request timeout in ms (default `5000`)
- **Telegram notifications (`backend/.env`):**
  - `TELEGRAM_BOT_TOKEN`: Telegram bot token from `@BotFather` (never committed or logged)
  - `TELEGRAM_DEFAULT_CHAT_ID`: fallback chat ID when a workflow does not specify `notificationDestination`
  - `TELEGRAM_API_BASE_URL`: defaults to `https://api.telegram.org`
  - `TELEGRAM_TIMEOUT_MS`: request timeout in ms (default `5000`)
  - `ALERT_TIMEZONE`: IANA time zone for alert times (default `UTC`)
  - `DASHBOARD_URL`: optional dashboard address; alerts then link to `#/incidents/<id>` (Telegram buttons appear only for public `https` addresses)
  - `N8N_BASE_URL`: your n8n origin, so alerts can link straight to the failed run
  - `ALLOW_SIGNUP` / `AUTH_DISABLED` / `TRUST_PROXY`: account sign-up, login off for local demos, and Secure cookies behind a proxy

### Explanations and alert format
- The AI model is asked for a JSON object (`whatHappened`, `impact`, `nextSteps` (1-2), `uncertainty`) built from the workflow name, platform, failed step, error category, and sanitized error. Output is validated: malformed JSON, missing fields, or text claiming the AI inspected or fixed anything is discarded in favour of the deterministic, category-based explanation. AI text is labelled as AI-written in the dashboard and alert.
- Workflow name, platform, counts, timestamps, retry state, and recovery state always come from stored event data, never from the AI.
- Telegram alerts are plain text (no parse mode) with short labelled lines: automation, platform, failed step, urgency, issue, what this means, what to check, status (retry scheduled/sent is never described as recovered), first/last seen, and incident number. Internal IDs stay in the dashboard.

### Behavior When External Services Are Unavailable
- **AI unavailable / disabled / timed out / invalid output:** The backend stores a deterministic, sanitized fallback summary (`ai_summary_status = "FALLBACK"`) and continues monitoring and alerting normally. AI output never modifies incident status, severity, or resolution.
- **Telegram unconfigured / API failure / timeout:** Delivery failures are recorded in `alert_attempts` (`delivery_status = "FAILED"`) without rolling back execution or incident records, and without logging bot tokens or chat IDs. Duplicate alerts for active incidents are suppressed (`"SKIPPED"`) unless severity escalates.

### Safe Local Test Procedure (Offline / Mocked)
With `AI_PROVIDER=disabled` and no Telegram credentials, sending 3 failures within 10 minutes on either `/webhooks/n8n` or `/webhooks/zapier` still persists the incident, escalates it to `CRITICAL`, stores a fallback summary, and records the failed `alert_attempts` row without rolling back monitoring state. The automated suite (`cd backend && npm test`) exercises full mocked HTTP flows for both AI and Telegram.

## Persistent Retry Execution

- **Deterministic eligibility:** Transient failures (`http_503`, `http_429`, `http_5xx`, `timeout`, `network_error`) are retryable; `http_401`, `http_403`, `validation_error`, and other errors are marked `NON_RETRYABLE`.
- **Retry limits & delays:** Maximum `RETRY_MAX_ATTEMPTS=2` automatic retries per original execution (`RETRY_FIRST_DELAY_SECONDS=30` after initial failure, `RETRY_SECOND_DELAY_SECONDS=60` after first retry fails). Retry executions referencing `originalExecutionId` / `retryOf` never reset the counter.
- **SSRF-safe configured callbacks:** Callback URLs are read strictly from server configuration (`RETRY_CALLBACK_URL_N8N`, `RETRY_CALLBACK_URL_ZAPIER`, or `RETRY_CALLBACK_WORKFLOWS_JSON`) and validated against HTTPS and private/loopback/metadata IP ranges (`RETRY_ALLOW_LOCALHOST_CALLBACKS=false` by default; set `true` only for local loopback test servers). Untrusted webhook payloads cannot supply callback URLs. Live HTTP callback requests pin a single DNS lookup per connection (`node:http`/`node:https`) and reject `3xx` redirects without following them.
- **Claim lease & idempotency:** Each claimed retry holds a persistent `claim_expires_at` lease (`RETRY_CLAIM_LEASE_SECONDS`, default `30s`) and sends a deterministic `Idempotency-Key` header/body field per attempt. Expired `PENDING` claims are reclaimed on restart without incrementing `attempt_count` or creating duplicate attempt rows. Because HTTP callbacks cannot guarantee exactly-once remote execution if a crash occurs after the remote receiver accepts the request but before the response is persisted locally, callbacks are at-least-once with receiver idempotency keys.
- **Provider support:** n8n retries call the workflow's own HTTPS production webhook (set per workflow with `RETRY_CALLBACK_WORKFLOWS_JSON`, e.g. `{"n8n:<workflow id>":"https://<you>.app.n8n.cloud/webhook/<path>"}`), which runs the workflow again; its next reported run decides recovery. Zapier offers no way to re-run a failed Zap run from outside, so Zapier retries are recorded as `NO_CALLBACK` ("Automatic retry not available") unless you build a dedicated retry Zap.
- **Missing callback & recovery:** If no valid callback is configured, the retry state records `NO_CALLBACK` without dispatching. Dispatched retries never resolve incidents on their own; only a subsequent `SUCCESS` execution triggers verified recovery. When retries are exhausted, retries stop and the notification flow preserves/alerts the incident state.

## Frontend-Facing Backend API (`/api`)

- `GET /api/workflows` — Workflow overview with `healthStatus`, `successRate`, and separate `latestExecutionStatus` (optional `?platform=n8n|zapier&healthStatus=...`).
- `GET /api/workflows/:workflowId` — Single workflow overview and health summary.
- `GET /api/executions` — Recent execution history with sanitized errors (optional `?workflowId=...&platform=...&status=...&limit=1..100`).
- `GET /api/incidents` — Incident list (optional `?status=OPEN|ACKNOWLEDGED|RESOLVED&severity=DEGRADED|CRITICAL&workflowId=...&limit=1..100`).
- `GET /api/incidents/:incidentId` — Incident details including `aiSummary`, `sanitizedDiagnosticError`, `relatedExecutions`, `retryState`, `retryAttempts`, and masked `alertAttempts`.
- `POST /api/incidents/:incidentId/acknowledge` — Acknowledge an `OPEN` incident.
- `POST /api/incidents/:incidentId/resolve` — Manually resolve an `OPEN`/`ACKNOWLEDGED` incident (optional `{ "resolutionMethod": "..." }`); cancels active scheduled retries for that incident.
- `GET /api/setup/status` — Which settings are present (booleans and AI model name only, never secret values) and how many events each platform has sent.
- `POST /api/setup/test-telegram` / `POST /api/setup/test-ai` — Send a Telegram test message to the default chat / run a sample AI explanation (nothing stored). Limited to one call per 15 seconds each.

## Background Workers

- `RetryWorker` (`RETRY_POLL_INTERVAL_MS`, default `1000` ms) and `OverdueEvaluationWorker` (`OVERDUE_POLL_INTERVAL_MS`, default `10000` ms) start with the server and stop cleanly on `SIGINT`/`SIGTERM`.

## Frontend Dashboard (Local Development)

1. Install dependencies:
   ```bash
   cd frontend
   npm install
   ```
2. Run tests and build:
   ```bash
   npm test
   npm run build
   ```
3. Start the Vite dev server (proxies `/api`, `/health`, and `/webhooks` to `http://127.0.0.1:3000` by default, or set `VITE_API_TARGET`):
   ```bash
   npm run dev
   ```

## Deployment & Access-Control Notes

- **Hosting:** `render.yaml` deploys a Render Static Site (dashboard), a Render Web Service (API + webhooks) and Render PostgreSQL. Step-by-step guide: [docs/DEPLOY_RENDER.md](DEPLOY_RENDER.md).
- **Database:** set `DATABASE_URL` to use PostgreSQL; without it the app uses the local SQLite file at `DATABASE_PATH`. Never rely on a container's local disk for hosted data.
- **Access control:** the dashboard and every `/api/*` route need a signed-in account (session cookie: HttpOnly, SameSite=Lax, Secure behind HTTPS with `TRUST_PROXY=true`). The first account becomes the owner; later sign-ups stay closed unless `ALLOW_SIGNUP=true`.
- **One workspace:** every signed-in account sees the same workflows, incidents and keys. Keep sign-up closed; per-user isolation is not implemented.
- **Webhooks:** only `POST /webhooks/n8n` and `POST /webhooks/zapier` are meant for the internet, each protected by `N8N_WEBHOOK_SECRET` / `ZAPIER_WEBHOOK_SECRET` (header `x-webhook-secret`). Keep `RETRY_ALLOW_LOCALHOST_CALLBACKS=false` in production.
- **Saved keys:** keys entered on the Setup page are encrypted with `SETTINGS_ENCRYPTION_KEY` (hosted) or a local `.monitor-key` file (laptop).

## Health check before a demo

```bash
./healthcheck.sh          # wakes Render, checks site, API, database, security, n8n Cloud, GitHub
./healthcheck.sh --tests  # also runs the backend and frontend tests
./healthcheck.sh --demo   # also runs a live n8n failure → alert → recovery (sends Telegram messages)
```
