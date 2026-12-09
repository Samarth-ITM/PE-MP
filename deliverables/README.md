# Case Study 199: AI-Powered Multi-App Workflow Reliability Monitor

## Deliverables and completion checklist

Live system: dashboard https://reliability-monitor.onrender.com · API https://reliability-monitor-api.onrender.com (Render, free plan).

Evidence labels: **A** = automated test in the repo · **L** = local integration run of the production build (`SYNTHETIC_EXAMPLES.md`) · **P** = live provider check (Render, n8n Cloud, Zapier, Telegram).

### Deliverables

| # | Required deliverable | Where it is | Status |
|---|---|---|---|
| D1 | Meta-workflow monitoring n8n/Zapier automations | The monitor service (`backend/`) + dashboard (`frontend/`). n8n Error Trigger meta-workflow: `workflows/n8n-error-handler-meta-workflow.json`, monitored sample: `workflows/n8n-monitored-workflow.json`. Zapier: `workflows/zapier-zap.md` | ✅ |
| D2 | Error summarization prompt with secret-redaction rules | `PROMPT_AND_REDACTION.md` (prompt, input template, 7 redaction rules, AI-output checks) | ✅ |
| D3 | Synthetic execution log examples and alerts | `SYNTHETIC_EXAMPLES.md`: 15 events (n8n, Zapier, security, delay, duplicate, recovery) with the exact responses and the 5 alerts they produced | ✅ |
| D4 | Retry, alert-deduplication and security test report | `TEST_REPORT.md`: backend 68/68, frontend 32/32, 15/15 synthetic scenarios, 0 leaked secrets | ✅ |

### Objectives

| # | Objective | How it is met | Evidence |
|---|---|---|---|
| O1 | Collect execution status, timestamps, workflow IDs and error messages | `POST /webhooks/n8n` and `/webhooks/zapier` store platform, workflow ID and name, execution ID, status, start/stop times, duration, failed step and the redacted error | A, L, P (n8n Cloud and Zapier both reach the live API) |
| O2 | Short plain-language summary while preserving the raw error | Every alert and problem page has "What happened / What it means / Do this next", plus the redacted raw error quoted underneath and in Technical details | A, L |
| O3 | Deterministic rules for retry eligibility and alert thresholds | Fixed retryable-category list, max 2 attempts at 30 s / 60 s; alert at 3 failures (`FAILURE_THRESHOLD_COUNT`) or a run over `DELAY_THRESHOLD_SECONDS`. The AI cannot change any of these | A, L |
| O4 | Never expose API keys, tokens or personal data in notifications | 7 redaction rules before storage, AI and Telegram; planted JWT, API key, password, email and phone: 0 found in output | A, L |

### Outcomes

| # | Outcome | How it is met | Evidence |
|---|---|---|---|
| R1 | Notify owners on repeated failure or delay threshold | Telegram alert "🚨 WORKFLOW FAILED" at the 3rd failure; "🐢 RUNNING LATE" when a run is over the threshold (also for runs still running) | A, L |
| R2 | Group related failures and link to execution details | One incident per platform + workflow + error category. Alerts carry "Open problem" (dashboard) and "Open in n8n" (exact execution) / "Open Zapier" (run history) buttons | A, L |
| R3 | Track resolution status and recurring failure causes | Status Open → Seen → Fixed (by a successful run) or Closed by hand; "✅ FIXED" message on recovery. Each automation page has a **Recurring causes** card counting how often each cause came back | A, L |
| R4 | Avoid infinite retry loops and duplicate incident alerts | Hard cap of 2 retry attempts, retries never close incidents, idempotency keys; duplicates of the same run ignored; one alert per incident, one recovery message | A, L |

### Extra, beyond the brief

- Hosted on Render with sign-in, HTTPS, security headers and an origin check on every change.
- Keys can be added from the dashboard (encrypted, checked with Google/Telegram before saving, never shown again).
- AI output is checked and discarded if it invents a step, a status code or a fix. Each explanation is labelled as AI or built-in.
- Read-only AI-agent access ("Copy for AI agent" brief and tokens) with secrets removed.
- Guided setup: a 2-step "get connected" checklist with copyable webhook addresses.
- Mobile-friendly dashboard (checked at 375 px).

### Live end-to-end on Render

| Check | Status |
|---|---|
| API and database up (`/health`) | ✅ P |
| Signed-out `/api/*` refused (401); foreign origin refused (403); webhooks without the right secret refused (401) | ✅ P |
| n8n Cloud → Render, Zapier → Render reach the API | ✅ P (requests arrived and were checked against the secret) |
| Live failure → Telegram alert → recovery, for n8n and Zapier | Runs as soon as the Telegram keys and webhook secrets are saved on Render (see `docs/DEPLOY_RENDER.md`) |

### How to reproduce

```bash
cd backend && npm install && npm test
```

```bash
cd frontend && npm install && npx vitest run
```
