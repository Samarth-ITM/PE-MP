<div align="center">

# Reliability Monitor for n8n & Zapier

**Know the moment your automations break.**<br>
One clear Telegram alert, a plain-language reason, and a "✅ Fixed" message when it really works again.

[![Live demo](https://img.shields.io/badge/live%20demo-reliability--monitor.onrender.com-4353d6?style=for-the-badge)](https://reliability-monitor.onrender.com)
[![Report](https://img.shields.io/badge/project%20report-PDF-1d1f24?style=for-the-badge)](docs/Project_Report_Case_Study_199.pdf)

[![Render](https://img.shields.io/badge/deployed%20on-Render-46e3b7?logo=render&logoColor=white)](https://reliability-monitor-api.onrender.com/health)
![Tests](https://img.shields.io/badge/tests-101%20passing-2ea043)
![Node](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232a?logo=react&logoColor=61dafb)
![Gemini](https://img.shields.io/badge/AI-Gemini-8e75b2?logo=googlegemini&logoColor=white)
![Telegram](https://img.shields.io/badge/alerts-Telegram-26a5e4?logo=telegram&logoColor=white)

<img src="docs/images/landing.png" alt="Reliability Monitor landing page" width="860">

</div>

---

## About

**Case Study 199 · AI-Powered Multi-App Workflow Reliability Monitor**
Samarth Navale · Roll no. 150096725148 · AI and Prompt Engineering · Cohort Sam Altman

An organization runs several n8n and Zapier automations and needs to know when one fails or runs late. This project receives every run result from both platforms and applies fixed rules to decide when something is a real problem. It then sends the owner one Telegram alert per problem: Google Gemini explains the failure in plain words, the original error is kept for diagnosis, and secrets are removed before anything is stored or sent.

| | |
|---|---|
| 🌐 **Live dashboard** | https://reliability-monitor.onrender.com |
| ⚙️ **API on Render** | https://reliability-monitor-api.onrender.com/health |
| 📄 **Project report** | [docs/Project_Report_Case_Study_199.pdf](docs/Project_Report_Case_Study_199.pdf) |
| ✅ **Case-study checklist** | [deliverables/README.md](deliverables/README.md) |

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/images/dashboard-overview.png" alt="Overview"><br><sub><b>Overview.</b> Three real n8n failures became one open problem.</sub></td>
<td width="50%"><img src="docs/images/problem-details.png" alt="Problem details"><br><sub><b>Problem page.</b> Timeline and an explanation written by Gemini.</sub></td>
</tr>
<tr>
<td><img src="docs/images/telegram-alert.jpg" alt="Telegram alert"><br><sub><b>Telegram alert.</b> Sent once, at the 3rd failure, with links to the problem and the n8n run.</sub></td>
<td><img src="docs/images/telegram-fixed.jpg" alt="Telegram fixed message"><br><sub><b>✅ Fixed.</b> A successful run closed the problem automatically.</sub></td>
</tr>
<tr>
<td><img src="docs/images/problem-redacted-runs.png" alt="Redacted error"><br><sub><b>Secrets removed.</b> The raw error is kept, with the key and email replaced by <code>[REDACTED]</code>.</sub></td>
<td><img src="docs/images/automation-recurring-causes.png" alt="Recurring causes"><br><sub><b>Recurring causes.</b> How often each cause came back.</sub></td>
</tr>
<tr>
<td><img src="docs/images/n8n-monitored-workflow.png" alt="n8n workflow"><br><sub><b>n8n.</b> The watched workflow.</sub></td>
<td><img src="docs/images/n8n-error-reporter.png" alt="n8n meta-workflow"><br><sub><b>n8n meta-workflow.</b> The Error Trigger reports every failure.</sub></td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
    N["n8n Cloud: Error Trigger workflow"] -- secret header --> M
    Z["Zapier: Catch Hook + POST"] -- secret header --> M
    M["Monitor API: redact, group, rules"] --> DB[("Postgres")]
    M -- redacted fields only --> G["Gemini: plain-language summary"]
    M --> T["Telegram: one alert, then fixed"]
    DB --> D["Dashboard: React, sign-in"]
```

1. **Authenticate.** Each webhook needs a shared secret header; anything else gets `401`.
2. **Redact.** Authorization headers, API keys, tokens, JWTs, passwords, emails and phone numbers become `[REDACTED]` before storage, AI or Telegram.
3. **Group.** n8n and Zapier payloads become one run record. Repeat deliveries of the same run are ignored, and failures are grouped by platform, workflow and error type.
4. **Decide with fixed rules.** The 3rd failure raises a critical problem and one alert. A run over 300 s raises a "running late" alert. Only temporary errors are retried, at most twice. Only a real successful run closes a problem.
5. **Explain.** Gemini sees only redacted, length-limited fields. Its answer is discarded if it invents a step, a status code or a fix, and a built-in explanation is used instead.

> The AI never makes a decision. Rules decide when to alert, retry and close; the AI only writes the sentence a person reads.

## Case study coverage

| Requirement | Status | Where |
|---|:-:|---|
| Collect status, timestamps, workflow IDs, errors | ✅ | `/webhooks/n8n`, `/webhooks/zapier` |
| Plain-language summary + raw error preserved | ✅ | [Prompt and redaction rules](deliverables/PROMPT_AND_REDACTION.md) |
| Deterministic retry and alert rules | ✅ | [Test report](deliverables/TEST_REPORT.md) |
| No keys, tokens or personal data in notifications | ✅ | 7 redaction rules, 0 leaks in tests |
| Alert on repeated failure or delay | ✅ | Telegram 🚨 and 🐢 alerts |
| Group failures, link to execution details | ✅ | "Open in n8n" links to the exact run |
| Track resolution and recurring causes | ✅ | Open → Seen → Fixed, Recurring causes card |
| No infinite retries, no duplicate alerts | ✅ | Max 2 retries, duplicate runs ignored |

**Deliverables:** [meta-workflows](deliverables/workflows/) · [summarization prompt and redaction rules](deliverables/PROMPT_AND_REDACTION.md) · [synthetic logs and alerts](deliverables/SYNTHETIC_EXAMPLES.md) · [retry, dedup and security tests](deliverables/TEST_REPORT.md) · [live test results](deliverables/LIVE_TEST_RESULTS.md) · [final check](deliverables/FINAL_CHECK_REPORT.md)

## Testing

| Suite | Result |
|---|---|
| Backend (rules, retries, dedup, redaction, webhooks, AI checks, Telegram) | **69 / 69** |
| Frontend | **32 / 32** |
| Synthetic scenarios with planted secrets | **15 / 15**, 0 leaked |
| Live n8n Cloud and Zapier: failure → one alert → recovery → ✅ | **Pass** |
| Live security checks (secrets, sign-in, origin, HTTPS, headers) | **Pass** |

## Deployment

Hosted on **Render** from [`render.yaml`](render.yaml) (Blueprint, Singapore region):

| Service | Type | URL |
|---|---|---|
| `reliability-monitor` | Static site (dashboard) | https://reliability-monitor.onrender.com |
| `reliability-monitor-api` | Web service (API + webhooks) | https://reliability-monitor-api.onrender.com |
| `reliability-monitor-db` | PostgreSQL | private, no internet access |

Secrets live only in Render's environment settings, never in the repo. Step-by-step guide: [docs/DEPLOY_RENDER.md](docs/DEPLOY_RENDER.md).

**Before a demo**, wake the free server and check everything with one command:

```bash
./healthcheck.sh            # wakes Render, checks site, API, database, security, n8n Cloud, GitHub
./healthcheck.sh --tests    # also runs all tests
./healthcheck.sh --demo     # also runs a live n8n failure → alert → recovery (sends Telegram messages)
```

## Run it locally

Needs Node.js 22.5+.

```bash
cp backend/.env.example backend/.env   # fill in the values; each line is explained
./start.sh --local                     # monitor + dashboard on http://localhost:5173
./stop.sh
```

Full setup, n8n and Zapier configuration, and API reference: [docs/SETUP.md](docs/SETUP.md).

## Project structure

```
backend/        Express API, webhook receivers, rules, redaction, Gemini, Telegram (TypeScript)
frontend/       React + Vite dashboard and landing page
deliverables/   Case-study deliverables, test reports, workflow exports
docs/           Project report (PDF), setup and deployment guides, screenshots
render.yaml     Render Blueprint
healthcheck.sh  One-command live health check
```

## Tech stack

TypeScript · Node.js 22 · Express · PostgreSQL (SQLite locally) · React · Vite · Google Gemini · Telegram Bot API · n8n · Zapier · Render

---

<div align="center"><sub>Built by <b>Samarth Navale</b> for Case Study 199, AI and Prompt Engineering.</sub></div>
