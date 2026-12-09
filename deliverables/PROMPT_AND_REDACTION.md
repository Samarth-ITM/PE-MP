# Error summarization prompt and secret-redaction rules

Source of truth: `backend/src/services/aiSummaryService.ts` (prompt), `backend/src/utils/sanitizer.ts` (redaction), `backend/src/services/incidentExplainer.ts` (output checks and rule-based fallback).

## 1. Order of operations

```
raw error from n8n / Zapier
  │
  ├─► sanitizeDiagnosticText()      ← secrets, tokens, emails, phones removed BEFORE anything is stored
  │       │
  │       ├─► stored as sanitized_diagnostic_error   (the "raw error for diagnosis", already safe)
  │       │
  │       └─► buildSanitizedAiPrompt()  ← only sanitized, length-capped fields go to the AI
  │               │
  │               ▼
  │         Gemini (temperature 0.1, JSON only, timeout)
  │               │
  │               ▼
  │         parseAiExplanation() + findUnsupportedClaim()   ← AI output is untrusted
  │               │ valid                     │ invalid / timeout / no key
  │               ▼                           ▼
  │         GENERATED explanation      FALLBACK rule-based explanation
  │
  └─► Telegram alert = plain-language explanation + the sanitized raw error, quoted
```

The raw unsanitized text is never written to the database, logs, alerts or the AI request.

## 2. System prompt (sent verbatim)

> You explain automation failures to a non-technical person who is new to n8n and Zapier.
> Reply with a single JSON object only, no markdown, with exactly these keys:
> "whatHappened" (1-2 plain sentences on what failed, using only the evidence given; briefly explain any technical term such as an HTTP status code),
> "impact" (1 sentence on what this likely means for the user; use "may" when unsure; never invent consequences such as lost money, customers, or data the evidence does not mention),
> "nextSteps" (array of 1 or 2 short, safe things the user can check in their own n8n or Zapier account; name the failed step when it is given),
> "uncertainty" (what information is missing if that limits the explanation, e.g. no error message or no failed step; otherwise null).
> Only name a step if it appears as "Failed step" in the input, and only mention status codes that appear in the input.
> You have not looked at the user's account and have not fixed, retried, or changed anything; never say or imply that you did.
> Do not mention retry status, occurrence counts, timestamps, or incident numbers; the app shows those separately.
> Never suggest sharing passwords or keys, deleting data, or turning off security.
> Do not copy long raw error text, IDs, URLs, tokens, email addresses, or payload data.

## 3. User message template (only sanitized, length-capped fields)

```
Platform: n8n
Workflow name: Invoice Sender                       (max 120 chars)
Problem type: run failed | run was slow or did not finish in time
Failed step: Call Billing API | not reported        (max 80 chars)
Error category: http_503 (the service was temporarily unavailable)
Error message: HTTP 503 Service Unavailable. Request had Authorization: [REDACTED] api_key=[REDACTED] ...   (max 400 chars, already redacted)
Failures recorded so far: 3
Run duration: 620 seconds                           (delays only)

Verified context from the monitor (use to understand the situation; do not restate):
First seen: …  Last seen: …
Earlier closed problems of this kind for this automation (last 30 days): 1
Automatic retry: …
Recovery confirmed by a successful run: no
```

Generation settings: `temperature 0.1`, `responseMimeType application/json`, `maxOutputTokens 1024`, request timeout from `AI_TIMEOUT_MS`.

## 4. Secret-redaction rules (applied in this order)

| # | Rule | Example in | Example out |
|---|------|------------|-------------|
| 1 | Credentials inside URLs | `https://bob:pa55@api.x.com` | `https://[REDACTED]:[REDACTED]@api.x.com` |
| 2 | `Authorization:` header values (Bearer, Basic, Token) | `Authorization: Bearer abc.def` | `Authorization: [REDACTED]` |
| 3 | Bare `Bearer` / `Basic` tokens (8+ chars) | `Bearer eyJ…` | `Bearer [REDACTED]` |
| 4 | Key/value secrets: `api_key`, `access_token`, `refresh_token`, `client_secret`, `private_key`, `auth_token`, `x-api-key`, `secret`, `password`, `passwd`, `pwd`, `token` with `=` or `:` | `password=hunter2` | `password=[REDACTED]` |
| 5 | Known token formats: OpenAI `sk-…`, Stripe `pk_live/test_…`, GitHub `ghp_…`, Slack `xox…`, Google `AIza…`, JWTs `eyJ….….…`, Telegram `bot123456:…` | `AIzaSy…` | `[REDACTED]` |
| 6 | Email addresses (personal data) | `jane.doe@example.com` | `[REDACTED]` |
| 7 | Phone numbers (personal data) | `+1 415-555-0100` | `[REDACTED]` |

Extra protections:
- Text is cleaned of control characters and capped in length before storage, the AI request and Telegram.
- Telegram messages are sent as plain text (no HTML/Markdown parsing), so hostile-looking error text cannot change formatting or inject links.
- Retry callbacks never send the error text, only IDs, the category and the attempt number.
- The Telegram bot token, Gemini key and webhook secrets are never included in any message, log line or API response. Keys saved in the dashboard are encrypted (AES-256-GCM) and can be replaced or removed but never shown again.

## 5. Checks on the AI's answer (AI output is untrusted)

The AI's reply is discarded and the rule-based explanation is used instead when it:
- is not valid JSON in the required shape, or is empty;
- claims an action was taken ("I restarted…", "I fixed…");
- claims the problem is resolved (only a successful run can close an incident);
- gives unsafe advice (share a password or key, delete data, disable security);
- mentions an HTTP status code that is not in the evidence;
- names a workflow step that was not reported as the failed step.

The AI can never change an incident's status, severity, grouping, retry decision or resolution. Those are decided by deterministic rules (see `TEST_REPORT.md`). Each incident records whether its text is `GENERATED` (AI) or `FALLBACK` (rule-based), and the dashboard labels fallback text as "not written by AI".
