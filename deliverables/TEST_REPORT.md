# Retry, alert-deduplication and security test report

Date: 2026-12-09. Branch: `feat/final-release-render`.

Evidence labels:
- **Automated**: a test in the repository that runs with `npm test`.
- **Local integration**: the production build run locally against fake Telegram and retry endpoints (see `SYNTHETIC_EXAMPLES.md`).
- **Live provider**: checked against the real Render deployment, n8n Cloud or Zapier.

## Result summary

| Suite | Result |
|---|---|
| Backend (`cd backend && npm test`) | **70 / 70 passed**, 0 failed |
| Frontend (`cd frontend && npx vitest run`) | **32 / 32 passed**, 0 failed |
| Synthetic scenario run (15+ events, `SYNTHETIC_EXAMPLES.md`) | **All scenarios behaved as expected**; 0 planted secrets found in alerts, retry calls or the database |

## 1. Retry rules (deterministic, no AI involvement)

| Rule | How it is enforced | Evidence |
|---|---|---|
| Only temporary errors are retried: `http_503`, `http_429`, `http_5xx`, `timeout`, `network_error`, `transient_error` | Fixed allow-list in `retryPolicy.ts` | Automated: "classifies retryable vs non-retryable categories and blocks unsafe SSRF callback URLs" |
| At most **2 attempts** per failed execution, at fixed 30 s and 60 s delays | Attempt counter persisted in `retry_states` | Automated: "schedules exact 30s and 60s retries, enforces max 2 attempts, and never resolves incident from retries alone" |
| **No infinite retry loops**: hard attempt cap, a retry never schedules another retry beyond the cap, and a retry never closes an incident | Same as above; incident closes only on a real successful run | Automated (same test); Local integration: 4 failures → 4 callbacks, each `attempt 1 of 2` |
| A retry is sent only to an address configured on the server, never one taken from the incoming event | `RETRY_CALLBACK_WORKFLOWS_JSON` / `RETRY_CALLBACK_URL_*`; SSRF checks block private addresses, DNS rebinding and redirects | Automated: "real socket transport pins single DNS lookup, blocks DNS rebinding before connect, and rejects redirects" |
| The same retry is never sent twice, even after a crash | Deterministic `Idempotency-Key` (`wrm-retry:<platform>:<workflow>:<execution>:attempt-<n>`) plus a concurrency lock | Automated: "sends deterministic Idempotency-Key when recovering after crash…", "protects against concurrent dispatch and persists retry schedule across DB restart"; Local integration: header present on every callback |
| A slow retry endpoint cannot slow down webhook intake | Retries run in a background worker | Automated: "webhook ingestion stays responsive while slow callback runs in RetryWorker" |
| Alerts say "a retry is not a fix" | Alert text distinguishes scheduled, sent and verified recovery | Automated: "alert and status text distinguish scheduled or sent retries from verified recovery" |

## 2. Alert thresholds and deduplication

| Rule | Evidence |
|---|---|
| Failures for the same platform + workflow + error category are **grouped into one incident** | Automated: "groups incidents by platform+workflow+category and escalates to CRITICAL only within 10-minute window"; Local integration N1–N5 (all on incident #1) |
| Alert when a workflow fails **3 times** (`FAILURE_THRESHOLD_COUNT`) | Local integration N3: severity DEGRADED → CRITICAL, one alert |
| Alert when a run exceeds the **delay threshold** (`DELAY_THRESHOLD_SECONDS`), including runs still `RUNNING` past the threshold | Automated: "detects delays on completed and overdue RUNNING executions…", "OverdueEvaluationWorker detects overdue RUNNING executions, deduplicates…", "POST /webhooks/n8n derives real duration from timestamps, enforces delay boundaries…"; Local integration D1 |
| The **same execution delivered twice** is recorded once (`duplicate: true`), no second alert | Automated: "handles idempotent duplicates and rejects conflicting duplicates", "a re-delivered run with only new timestamps is a duplicate…"; Local integration N4 |
| **More failures in an already-alerted incident** do not send another alert | Automated: "coordinator … suppresses duplicates"; Local integration N5 |
| Failures arriving while the AI is still answering still produce **exactly one** alert | Automated: "failures arriving while Gemini is still answering produce only one alert" |
| Exactly **one recovery message**, only after a real alert, never for manual closing | Automated: "recovery message is sent once, only after a real alert, and never for manual closing"; Local integration N6, Z4 |
| Recovery closes only the **matching** incident category | Automated: "resolves only matching incident category on recovery and supports manual resolution" |
| A dropped connection to Telegram is retried once, never duplicated | Automated: "Telegram: one retry after a dropped connection, but never after an HTTP answer or a timeout"; **Live provider**: see `LIVE_TEST_RESULTS.md` |
| Telegram being down never loses monitoring data | Automated: "Telegram failure, timeout, and missing config record FAILED alert_attempts without rolling back monitoring" |

## 3. Security

| Check | Evidence |
|---|---|
| Webhooks reject a missing or wrong `x-webhook-secret` (401), and **fail closed** when no secret is configured | Automated: n8n and Zapier "enforce webhook authentication and fail closed when unconfigured"; Local integration S1–S3; **Live provider**: Render returned 401 to n8n Cloud and to Zapier while their secret was still the old one |
| Secrets and personal data are redacted before storage, AI and alerts | Automated: "sanitizes secrets and personal data…", "prevents storing unsanitized secrets", "long names, long errors, and secrets stay bounded and redacted…"; Local integration: JWT, `sk_live_…`, email, phone and password planted, 0 found in alerts, retry calls or the database |
| The AI receives only redacted, length-capped fields, and its output cannot change status, severity or resolution | Automated: "AiSummaryService sends strictly sanitized input…", "AI output is treated as untrusted text…", "AI grounding check rejects invented steps, status codes, recovery claims, and unsafe advice" |
| Alerts cannot be hijacked by hostile error text | Automated: "alerts handle Unicode and hostile-looking text safely and stay within Telegram limits" |
| Saved keys are encrypted (AES-256-GCM), never shown again, and setup checks return only status values | Automated: "KeyStore with SETTINGS_ENCRYPTION_KEY (hosted mode) survives restarts and fails closed with another secret", "setup endpoints report readiness without revealing secrets…" |
| Dashboard requires sign-in; passwords stored hashed; changes only accepted from the dashboard's own origin | Automated: accounts and origin-guard tests; **Live provider**: `/api/*` returns 401 when signed out, a foreign Origin gets 403 |
| HTTPS only, security headers, no source maps, no secrets in the frontend bundle | **Live provider** (checked on Render on 2026-12-09) |
| AI-agent access is read-only and secrets are removed from the agent brief | Automated: "agents: copyable brief and read-only token access, with secrets removed" |

## 4. Known limits (stated plainly)

- Free Render plan: the API sleeps after 15 minutes idle. The first request then takes about a minute, and background timers (delay and retry workers) pause while it sleeps. The free database expires after 30 days and has no backups.
- Zapier has no public link to a single run, so Zapier alerts link to the Zap run history. n8n alerts link to the exact execution.
- Zapier does not report which step failed. The monitor says "not reported by Zapier" instead of guessing.
- Automatic retry needs a retry webhook configured per workflow. Without one, alerts say "Automatic retry is not set up for this workflow".
- One shared workspace: everyone who signs in sees the same workflows (no per-team separation).
- n8n Error Trigger only supplies `execution.startedAt` (and `stoppedAt` where available) after an execution is saved in n8n; if a trigger node itself crashes before persistence, `execution.startedAt` is absent and `/webhooks/n8n` rejects the payload with `400` rather than substituting the error-handler workflow's timestamp. When `stoppedAt` is omitted/`null`, `durationMs` stays `null` (unknown duration) rather than inventing `0 ms`.
