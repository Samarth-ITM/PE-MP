# Live Integration Test & Demonstration Report

**Project:** AI-Powered Multi-App Workflow Reliability Monitor  
**Report Date:** 2026-12-08 (15:05 IST / 09:35 UTC)  
**PRD Source of Truth:** `docs/CORE_PRD.md`

---

## 0. Final pass (2026-12-08, 17:30–17:40 IST)

This section supersedes older statements below about the local retry receiver (`127.0.0.1:4010`), which is no longer used.

| Check | Provider | Result |
| --- | --- | --- |
| Success event | n8n Cloud (exec 29), Zapier | Recorded as SUCCESS |
| 3 controlled failures → incident | n8n Cloud | Incident #8, CRITICAL, failed step "Stop and Error", Gemini explanation GENERATED |
| Telegram alert (IST time) | n8n, Zapier | SENT; times shown as IST (12:01 UTC → 17:31 IST) |
| Retry dispatch → real re-run → recovery | n8n Cloud | Retry POST to the workflow's production webhook accepted (HTTP 200); n8n exec 36 SUCCESS; incident #8 AUTOMATIC_RECOVERY; "Fixed" SENT |
| Failures, exact duplicate, grouping | Zapier | Incident #9: 4 distinct failures grouped, exact repeat ignored; Gemini GENERATED; "Failed step: not reported by Zapier" |
| Retry unavailable | Zapier | Recorded as NO_CALLBACK ("Automatic retry not available"); incident stayed open until a real success |
| Recovery | Zapier | Incidents #9 and #10 closed by real successful runs; "Fixed" SENT |
| Alert flood (5 failures in 5 s) | Zapier | Incident #10: 1 alert SENT, later ones SKIPPED as duplicates (after the per-incident alert-queue fix) |
| Secret redaction | Zapier | Test tokens in error text not present in API, DB, logs or alerts |
| Tunnel exposure | ngrok | `/`, `/api/*`, `/health`, GETs → 404; webhook POST without secret → 401 |

Defect found and fixed in this pass: two failures arriving while Gemini was still answering could both send a critical alert (seen on incident #9). Alert work is now serialized per incident; regression test added.

---

## 1. Summary

The full live demonstration and external integration verification completed against real external services, live Chrome DevTools inspection, a harmless local retry callback receiver, and persistent SQLite (`backend/data/monitor.db`):

- **Backend & Frontend Runtime:** **PASS** — Backend running on `http://localhost:3000` (`schemaVersion: 4`, SQLite `backend/data/monitor.db`) and Vite React dashboard running and open in Chrome at `http://localhost:5173/`.
- **Telegram Bot & Private Chat Delivery (Live API):** **PASS** — Bot `@pemptest9bot` (`9176703076`) paired with private test chat (`***7756`) via `/start`; direct test message (`messageId: 3`) and 4 live `CRITICAL` incident alerts (`Incidents #1`–`#4`) delivered (`deliveryStatus: "SENT"`).
- **Gemini AI Error Summarization (Live API):** **PASS** — Verified live `generateContent` using fast, low-cost `gemini-3.1-flash-lite` (plus configurable `gemini-3.5-flash-lite` model switch, pre-prompt secret/PII redaction, invalid-key fallback, and `1ms` timeout fallback). Grounded summaries (`aiSummaryStatus: "GENERATED"`) appeared across `Incidents #1`–`#5` without invented root causes.
- **n8n Cloud (Live External Platform):** **PASS** — Created, tested (Test URL + Production URL), and published disposable workflows `DEMO - Reliability Monitor` and `DEMO - Reliability Monitor Error Handler` on `pemptest9.app.n8n.cloud` posting via an isolated webhook-only reverse proxy (`/api/*` and `/health` returning `403`). Verified live `SUCCESS`, `Stop and Error` -> `Error Trigger` failure escalation, Telegram delivery, `401` invalid-auth rejection, `200 duplicate: true` / `409 CONFLICT` replay checks, and `AUTOMATIC_RECOVERY`.
- **Zapier (Live External Platform):** **PASS** — Created, tested, and published disposable Zap `DEMO - Reliability Monitor` (`388887125`) using `Webhooks by Zapier -> Catch Hook` + `Custom Request` (`POST /webhooks/zapier`). Verified live `SUCCESS` & controlled `FAILED` runs, `401` invalid-auth rejection, `200 duplicate: true` replay, Telegram delivery, `AUTOMATIC_RECOVERY`, and UI manual resolution cancelling active retries. *(Limitation noted honestly in Section 4: the Catch Hook Zap exercises a controlled `status: "failed"` event path; uncaught Zap step crashes would require a separate `Zapier Manager -> New Zap Error` Zap.)*
- **Retry Dispatch & Harmless Local Callback Receiver:** **PASS** — Verified live `RetryWorker` dispatches (`POST /retry/n8n`) with `x-retry-secret` and deterministic `Idempotency-Key` (`HTTP 202`), confirmed dispatch alone never resolves an incident, verified `AUTOMATIC_RECOVERY` on subsequent `SUCCESS`, and verified manual UI resolve transitions active retries to `CANCELLED`.
- **Browser Inspection (Desktop `1280x900` & Mobile `390x844`):** **PASS** — Verified all dashboard views, health vs. latest-execution separation, workflow execution history, incident details, Acknowledge & Resolve persistence across page reload, 0 console/network errors, and zero leaked secrets or PII.

**Overall Readiness:** **Approved for controlled demonstration and staging** with `/api/*` restricted to localhost/private access and webhook endpoints placed behind an HTTPS reverse proxy with shared-secret authentication.

---

## 2. Code Revision, Architecture & Environment

- **Code Revision:** Workspace is not a Git repository (`no-git`); validated after all fixes with `backend` `38/38` tests, `frontend` `6/6` tests, and `vite build` passing.
- **Runtime Environment:** macOS (`Node.js v26.8.2`, `npm 11.19.1`, SQLite via `node:sqlite`).
- **Outbound Proxy Handling:** Host environment uses `HTTPS_PROXY` + `NODE_EXTRA_CA_CERTS`; backend runs with `NODE_USE_ENV_PROXY=1` and `NO_PROXY=127.0.0.1,localhost` so external Gemini/Telegram API calls succeed while loopback callbacks (`127.0.0.1:4010`) stay direct.
- **Inbound Access Controls & Webhook Tunnel Isolation:**
  - Backend listens locally on port `3000`; `/api/*` is never exposed publicly.
  - Cloud webhooks from n8n and Zapier route through a temporary ngrok HTTPS tunnel terminated at a strict local webhook-only proxy (`127.0.0.1:3001`) that forwards **only** `POST /webhooks/n8n` and `POST /webhooks/zapier` (both enforcing shared-secret headers) and returns `HTTP 403` for `/api/*`, `/health`, and all other paths.

---

## 3. Integration Status Table

| Integration / Component | Status | Evidence Summary |
|---|---|---|
| **Backend (`http://localhost:3000`) & SQLite** | **PASS** | `/health?details=true` `ok`, `schemaVersion: 4`, persists across restarts (`backend/data/monitor.db`). Automated suite: **38/38 passed**. |
| **Frontend Dashboard (`http://localhost:5173/`)** | **PASS** | Running in Vite dev mode; verified live in Chrome at `1280x900` and `390x844`, 0 blocking console/network errors. Vitest: **6/6 passed**; `vite build` **PASS**. |
| **Telegram Alerts (Live API)** | **PASS** | `@pemptest9bot` live `getMe` `200`; private chat (`***7756`) configured; direct message (`messageId: 3`) + 4 live incident alerts (`SENT`) + invalid-chat `400` (`FAILED`) verified. |
| **Gemini Summaries (Live API)** | **PASS** | Live `gemini-3.1-flash-lite` (`GENERATED`) on `Incidents #1`–`#5`; `gemini-3.5-flash-lite` switch, secret/PII redaction, invalid-key fallback, and timeout fallback verified. |
| **n8n Cloud (Live External Platform)** | **PASS** | `DEMO - Reliability Monitor` & `DEMO - Reliability Monitor Error Handler` (`pemptest9.app.n8n.cloud`): Test URL, published Production URL, `Stop and Error` -> `Error Trigger`, recovery, duplicate & `401` checks pass. |
| **Zapier (Live External Platform)** | **PASS** | `DEMO - Reliability Monitor` (`388887125`): `Catch Hook` + `Custom Request` `POST /webhooks/zapier`, live `success` & controlled `failed`, recovery, duplicate & `401` checks pass. |
| **Retry & Harmless Callback Receiver** | **PASS** | Live `RetryWorker` -> `http://127.0.0.1:4010/retry/n8n` (`HTTP 202`, `Idempotency-Key`, `secretMatch: true`), non-recovery before `SUCCESS`, `AUTOMATIC_RECOVERY`, and manual-resolve `CANCELLED`. |

---

## 4. Live Test & Demonstration Results

### Step 1 & Step 2 — Runtime & Telegram Setup

| Check | Outcome | Details |
|---|---|---|
| Backend & Frontend startup | **PASS** | Backend (`npm run build && npm start`) healthy at `http://localhost:3000/health?details=true`; frontend (`npm run dev`) live at `http://localhost:5173/` and verified open in Chrome. |
| Telegram bot & `/start` pairing | **PASS** | `getMe` verified `@pemptest9bot` (`9176703076`); user `/start` yielded private chat (`***7756`), saved to `backend/.env` as `TELEGRAM_DEFAULT_CHAT_ID`. |
| Direct test & Incident `#1` alert | **PASS** | Direct message `messageId: 3` delivered. Triggered `DEMO - Telegram & Gemini Check` (`wf-tg-verify`, `Incident #1` `CRITICAL`): Gemini `GENERATED` summary, fake API key/email redacted (`[REDACTED]`), Telegram `alert_attempts` `#1` `SENT` (`***7756`). |

### Step 3 — n8n Cloud Live Verification

| Check | Outcome | Details |
|---|---|---|
| Disposable workflows created | **PASS** | `DEMO - Reliability Monitor` (`Cjt0xbZT7HJwMrp4`) and `DEMO - Reliability Monitor Error Handler` (`U5WvZfjT0mxhsNRM`, linked as Error Workflow). Auth uses masked `Header Auth` credential (`x-webhook-secret`). |
| Test URL -> Publish -> Production URL | **PASS** | Executed Test URL (`executionId: 4`, `SUCCESS`), published `DEMO - Reliability Monitor`, then executed Production URL (`executionId: 4` -> `SUCCESS`). |
| Failure escalation & Telegram alert (`Incident #2`) | **PASS** | 3 live `mode: "fail"` triggers hit `Stop and Error` -> `Error Trigger` -> `/webhooks/n8n`: escalated `Incident #2` to `CRITICAL`, redacted `FAKE_API_KEY_DO_NOT_USE_12345`, generated Gemini summary, sent Telegram alert (`id: 2`, `SENT`). |
| Recovery, duplicate replay & invalid auth | **PASS** | Live `mode: "success"` resolved `Incident #2` (`AUTOMATIC_RECOVERY`); invalid secret returned `401`; mismatched replay returned `409`; exact replay returned `200` (`duplicate: true`). |

### Step 4 — Zapier Live Verification

| Check | Outcome | Details |
|---|---|---|
| Disposable Zap created & published | **PASS** | `DEMO - Reliability Monitor` (`388887125`), `Webhooks by Zapier -> Catch Hook` + `Custom Request` `POST /webhooks/zapier`, published & On. |
| Live success, controlled failure & Telegram alert (`Incident #3`) | **PASS** | Live Catch Hook `success` (`zap-init-1`, `zap-ok-*`) ingested cleanly; 3 controlled `failed` payloads created `Incident #3` (`CRITICAL`), redacted `FAKE_API_KEY_DO_NOT_USE_12345`, generated Gemini summary, and sent Telegram alert (`id: 3`, `SENT`). |
| Recovery, duplicate replay & invalid auth | **PASS** | Live Catch Hook `success` (`zap-recover-*`) resolved `Incident #3` (`AUTOMATIC_RECOVERY`); invalid secret returned `401`; exact replay returned `200` (`duplicate: true`). |
| Platform failure-path note | **INFO** | Zapier Webhooks trial supports controlled failure reporting via Zap inputs/paths (`status: "failed"` -> `Custom Request`), which was tested live. An uncaught internal step exception in an unrelated Zap requires a separate `Zapier Manager -> New Zap Error` Zap. |

### Step 5 — Gemini Live AI Verification

- **Model Used:** `gemini-3.1-flash-lite` (fast, low-cost active `generateContent` model verified on `v1beta/models` for the supplied key; configurable via `AI_MODEL`). `gemini-3.5-flash-lite` also passed in Phase 5 testing.
- **Grounded & Redacted Output:** `Incidents #1`–`#5` all received concise `GENERATED` summaries grounded in the HTTP 503 diagnostics with fake credentials/emails redacted prior to outbound provider calls (`api_key=[REDACTED]`, `user=[REDACTED]`).
- **Provider Failure Isolation:** Invalid key (`Gem-3`) and `1ms` timeout (`Gem-4`) fallback verified cleanly (`FALLBACK`, monitoring and Telegram alerts unaffected), and unit tests verify `38/38` passing.

### Step 6 — Full 15-Step Live Demonstration Sequence

| Steps | Verified Flow | Result |
|---|---|---|
| `6.1`–`6.3` | Chrome dashboard `http://localhost:5173/` shown -> live n8n `success` (`step6-ok-1`) -> workflow & execution updated in dashboard | **PASS** |
| `6.4`–`6.7` | 3 live n8n failures -> `Incident #4` created & escalated to `CRITICAL`, health `CRITICAL`, Gemini summary `GENERATED`, Telegram alert `#4` `SENT` (`***7756`), retry scheduled (`+30s`) | **PASS** |
| `6.8` | Clicked **Acknowledge Incident** on `Incident #4` in Chrome -> reloaded page -> `ACKNOWLEDGED` (`Dec 08, 2026, 02:55:15 PM`) persisted | **PASS** |
| `6.9`–`6.10` | Triggered live Zapier `success` (`zap-demo-ok-*`) and controlled Zapier `failed` (`zap-demo-fail-*`) -> `Incident #5` (`DEGRADED`, `OPEN`) appeared with retry scheduled | **PASS** |
| `6.11`–`6.13` | `RetryWorker` dispatched `Incident #4` Attempt `#1` to `http://127.0.0.1:4010/retry/n8n` (`HTTP 202`, `Idempotency-Key` recorded in receiver log); `Incident #4` stayed `ACKNOWLEDGED` until live n8n `success` (`step6-recover-*`) triggered `AUTOMATIC_RECOVERY` | **PASS** |
| `6.14`–`6.15` | Clicked **Resolve Incident** on `Incident #5` in Chrome -> status became `RESOLVED` (`MANUAL`), retry transitioned to `CANCELLED`; reloaded dashboard -> final state persisted | **PASS** |

*Saved sanitized dashboard screenshots (conversation artifacts):*
- `scratch/screenshots/dashboard-incident4-open.png`
- `scratch/screenshots/dashboard-desktop-final.png`
- `scratch/screenshots/dashboard-mobile-390.png`

### Step 7 — Desktop & Mobile Browser Inspection

- **Desktop (`1280x900`):** Verified Workflow Overview (`Health Status` separate from `Latest Execution`), Workflow Detail (`DEMO - Reliability Monitor` execution history showing redacted errors), Incidents list, Incident Detail (AI summary, sanitized diagnostic, retry & alert attempts), Acknowledge/Resolve controls, and `0` horizontal overflow (`scrollWidth: 1280`).
- **Mobile (`390x844`):** Verified responsive stacked-card rendering with `0` horizontal overflow (`scrollWidth: 390`) and `0` clipped interactive elements. *(Minor visual observation: overview/incident tables use inner vertical scroll containers with `max-height`, so stacked mobile cards scroll inside those panels.)*
- **Empty/Error/Not-Found Coverage & Console/Network:** Single-view SPA has 0 blocking console/network errors; empty, error, and 404 detail states verified in Vitest (`frontend/tests/App.test.tsx`, `6/6` passed). *(Optional post-Step-7 screenshot capture of n8n/Zapier execution tabs was skipped after subagent model quota `429`; n8n and Zapier live runs were verified via live HTTP webhook triggers and backend/UI persistence.)*

---

## 5. Defects Found & Fixed During Live Testing

1. **`GEMINI_API_KEY` ignored by `loadConfig()` (`backend/src/config/env.ts`):** Added fallback to `GEMINI_API_KEY` when `AI_PROVIDER === 'gemini'` and `AI_API_KEY` is unset, with unit regression test.
2. **Existing `GENERATED` AI summary overwritten by `FALLBACK` on escalation error (`backend/src/services/incidentNotificationService.ts`):** Preserved existing `GENERATED` summaries (`REUSED`) when an escalation refresh fails, with unit regression test.
3. **Empty `"error": { "message": "" }` rejected (`backend/src/integrations/adapterHelpers.ts`, `backend/src/integrations/n8nAdapter.ts`):** During live Zapier `Custom Request` testing, templates sending `"error": { "message": "" }` on `success` runs failed validation while top-level `errorMessage: ""` succeeded. Updated nested `{ message: "" }` handling to treat blank messages identically to empty top-level error strings (non-string or missing `message` still rejects with `400`), with regression test in `backend/tests/zapierIntegration.test.ts`.
4. **Zapier space-separated UTC timestamp (`backend/src/services/monitoringService.ts`):** Live Zapier `{{zap_meta_utc_iso}}` payloads combined with a `Z` suffix (`YYYY-MM-DD HH:mm:ssZ`) failed `Date.parse()`. Updated `parseIsoTimestamp()` to normalize space-separated `YYYY-MM-DD HH:mm:ss` timestamps to `T` before ISO-8601 parsing, with regression test in `backend/tests/zapierIntegration.test.ts`.

---

## 6. Security & Redaction Audit

- Verified live across SQLite (`workflows`, `executions`, `incidents`, `alert_attempts`, `retry_states`, `retry_attempts`), `/api/*` JSON responses, frontend UI, and backend runtime logs (`task-682.log`):
  - **`LIVE_LEAKS_FOUND: []`** — Zero leaks of `FAKE_API_KEY_DO_NOT_USE_12345`, `demo.user@example.invalid`, `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `N8N_WEBHOOK_SECRET`, `ZAPIER_WEBHOOK_SECRET`, `RETRY_CALLBACK_SECRET`, or `TELEGRAM_DEFAULT_CHAT_ID`.
  - Webhook-only proxy returns `HTTP 403` for `/api/*` and `/health`.
  - Unauthenticated webhook requests return `HTTP 401`.

---

## 7. Automated Test Suites (Post-Final-Edit)

- `cd backend && npm test` (`tsc && node --test dist/tests/*.test.js`): **38/38 passed, 0 failed** (`304.51ms`)
- `cd frontend && npm test` (`vitest run`): **6/6 passed, 0 failed** (`807ms`)
- `cd frontend && npm run build` (`tsc -b && vite build`): **PASS** (`36 modules`, `297ms`)

---

## 8. Running Services & Disposable Resources Created

- **Running Local Demo Services (left running per demonstration brief):**
  - Backend: `http://localhost:3000` (`node dist/src/server.js`)
  - Frontend: `http://localhost:5173/` (`vite`)
  - Harmless Local Retry Receiver: `http://127.0.0.1:4010/retry/*`
  - Webhook-Only Reverse Proxy (`127.0.0.1:3001`) + temporary `ngrok` HTTPS tunnel (exposing `/webhooks/n8n` and `/webhooks/zapier` only)
- **External Disposable Resources (remain Enabled/On for live demo):**
  - **n8n Cloud (`pemptest9.app.n8n.cloud`):** `DEMO - Reliability Monitor` (Published/On) and `DEMO - Reliability Monitor Error Handler` (Published/On)
  - **Zapier:** `DEMO - Reliability Monitor` (`388887125`, Published/On)
  - **Telegram:** Private test chat with `@pemptest9bot` (`***7756`)

**Post-Demo Cleanup Note:** Once evaluation finishes, turn off or delete the disposable n8n workflows, Zapier Zap, and `ngrok` tunnel, stop the local daemons, and clear `backend/data/monitor.db` / rotate demo webhook secrets if desired.
