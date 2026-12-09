# Synthetic execution logs and the alerts they produce

Generated on 2026-12-09 by sending synthetic n8n and Zapier events to the real monitor (production build, `NODE_ENV=production`) running locally. Telegram and the retry endpoint were local fakes that recorded exactly what the monitor sent. AI was switched off, so every explanation below is the built-in rule-based text. With a Gemini key, only the "What happened / What it means / Do this next" wording changes.

Settings: failure threshold 3 runs, delay threshold 300 s, alert time zone Asia/Kolkata, retry callback configured for `n8n:wf-invoice` only.

All secrets, tokens, emails and phone numbers in the requests below are fake values planted to prove redaction.

### S1 · Security: n8n event with **no** webhook secret

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <none>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "9001",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 401

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Invalid or missing webhook credentials."
  }
}
```

**Telegram:** no message sent for this event.

### S2 · Security: n8n event with a **wrong** webhook secret

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <wrong value>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "9001",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 401

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Invalid or missing webhook credentials."
  }
}
```

**Telegram:** no message sent for this event.

### S3 · Security: Zapier event with a **wrong** webhook secret

**Request:** `POST /webhooks/zapier` with header `x-webhook-secret: <wrong value>`

```json
{
  "zap": {
    "id": "zap-crm",
    "title": "CRM Lead Sync"
  },
  "attempt": {
    "id": "z-9001",
    "status": "failed",
    "startedAt": "2026-12-09T08:00:29.000Z",
    "completedAt": "2026-12-09T08:00:33.000Z"
  },
  "error": {
    "message": "HTTP 500 from CRM API, password=hunter2-SYNTHETIC"
  }
}
```

**Response:** HTTP 401

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Invalid or missing webhook credentials."
  }
}
```

**Telegram:** no message sent for this event.

### S4 · Validation: Malformed n8n body (no workflow id)

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "nope": 1
}
```

**Response:** HTTP 400

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "n8n payload field \"workflow.id / workflowId\" must be a non-empty string or number."
  }
}
```

**Telegram:** no message sent for this event.

### S5 · Validation: Error Trigger event with missing `startedAt` is rejected explicitly (never invents `0 ms`)

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "9002",
    "status": "error",
    "stoppedAt": "2026-12-09T08:00:33.000Z"
  }
}
```

**Response:** HTTP 400

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "n8n payload field \"execution.startedAt / startedAt\" must be a valid ISO-8601 timestamp string."
  }
}
```

**Telegram:** no message sent for this event.

### N1 · n8n repeated failure: Failure 1 of 3 (error text contains a JWT, an API key, an email and a phone number)

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1001",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 1,
  "failureIncidentSeverity": "DEGRADED",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Telegram:** no message sent for this event.

### N2 · n8n repeated failure: Failure 2 of 3

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1002",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 1,
  "failureIncidentSeverity": "DEGRADED",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Retry callback sent** (Idempotency-Key header present):

```json
{
  "sourcePlatform": "n8n",
  "workflowId": "wf-invoice",
  "originalExecutionId": "1001",
  "retryAttemptNumber": 1,
  "maxAttempts": 2,
  "idempotencyKey": "wrm-retry:n8n:wf-invoice:1001:attempt-1",
  "incidentId": 1,
  "errorCategory": "http_503"
}
```

**Telegram:** no message sent for this event.

### N3 · n8n repeated failure: Failure 3 of 3: threshold reached, severity becomes CRITICAL, one alert is sent

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1003",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 1,
  "failureIncidentSeverity": "CRITICAL",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Retry callback sent** (Idempotency-Key header present):

```json
{
  "sourcePlatform": "n8n",
  "workflowId": "wf-invoice",
  "originalExecutionId": "1002",
  "retryAttemptNumber": 1,
  "maxAttempts": 2,
  "idempotencyKey": "wrm-retry:n8n:wf-invoice:1002:attempt-1",
  "incidentId": 1,
  "errorCategory": "http_503"
}
```

**Retry callback sent** (Idempotency-Key header present):

```json
{
  "sourcePlatform": "n8n",
  "workflowId": "wf-invoice",
  "originalExecutionId": "1003",
  "retryAttemptNumber": 1,
  "maxAttempts": 2,
  "idempotencyKey": "wrm-retry:n8n:wf-invoice:1003:attempt-1",
  "incidentId": 1,
  "errorCategory": "http_503"
}
```

**Telegram alert sent** (buttons: 🔎 Open problem, ⚙️ Open in n8n):

```text
🚨 WORKFLOW FAILED · needs you
━━━━━━━━━━━━━━━━━━
⚡ TL;DR: "Invoice Sender" (n8n) failed 3 times at the "Call Billing API" step. Not fixed yet.

🧩 Workflow: Invoice Sender
🔌 Platform: n8n
❗ Problem: External service unavailable
📍 Step: Call Billing API
🔥 Urgency: High · it failed repeatedly in a short time
🕒 Seen: 9 Dec 2026, 13:30 IST · 3 failures

💬 What happened
An external service the automation depends on was temporarily unavailable. It answered "Service Unavailable" (HTTP 503). It failed at the "Call Billing API" step. Error reported: "HTTP 503 Service Unavailable. Request had Authorization: [REDACTED] api_key=[REDACTED] customer=[REDACTED] phone [REDACTED]"

📉 What it means
The failed runs did not finish, so anything this automation normally creates, updates, or sends during those runs may be missing.

🛠 Do this next
1. Open the workflow in n8n and look at the "Call Billing API" step. Check whether that service is having an outage, then run it again once it is back.

🔁 Retry: Scheduled for 9 Dec 2026, 13:30 IST (try 1 of 2). A retry is not a fix.
🩺 Fixed? Not yet. You'll get a ✅ message when a run succeeds.

🔎 Full details: https://reliability-monitor.onrender.com/#/incidents/1
⚙️ Open the run in n8n: https://pemptest9.app.n8n.cloud/workflow/wf-invoice/executions/1003
🤖 Want an AI agent to fix it? Open the problem and press “Copy for AI agent”.
━━━━━━━━━━━━━━━━━━
#problem1 · Reliability Monitor
```

### N4 · Deduplication: The same execution 1003 delivered again

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1003",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 200

```json
{
  "accepted": true,
  "duplicate": true,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": null,
  "failureIncidentSeverity": null,
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Telegram:** no message sent for this event.

### N5 · Deduplication: Failure 4 in the same incident: grouped, no second alert

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1004",
    "status": "error",
    "mode": "trigger",
    "startedAt": "2026-12-09T08:00:28.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z",
    "lastNodeExecuted": "Call Billing API",
    "error": {
      "message": "HTTP 503 Service Unavailable. Request had Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.c3ludGhldGljLXRva2Vu.c2lnbmF0dXJlLXZhbHVl api_key=sk_live_SYNTHETIC1234567890 customer=jane.doe@example.com phone +1 415-555-0100",
      "node": {
        "name": "Call Billing API"
      }
    }
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 1,
  "failureIncidentSeverity": "CRITICAL",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Retry callback sent** (Idempotency-Key header present):

```json
{
  "sourcePlatform": "n8n",
  "workflowId": "wf-invoice",
  "originalExecutionId": "1004",
  "retryAttemptNumber": 1,
  "maxAttempts": 2,
  "idempotencyKey": "wrm-retry:n8n:wf-invoice:1004:attempt-1",
  "incidentId": 1,
  "errorCategory": "http_503"
}
```

**Telegram:** no message sent for this event.

### N6 · Recovery: A successful run closes the incident and sends one recovery message

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1005",
    "status": "success",
    "startedAt": "2026-12-09T08:00:30.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "SUCCESS",
  "isDelayed": false,
  "failureIncidentId": null,
  "failureIncidentSeverity": null,
  "delayIncidentId": null,
  "resolvedIncidentIds": [
    1
  ]
}
```

**Telegram alert sent** (buttons: 🔎 Open problem, ⚙️ Open in n8n):

```text
✅ FIXED · working again
━━━━━━━━━━━━━━━━━━
⚡ TL;DR: "Invoice Sender" (n8n) ran successfully at 9 Dec 2026, 13:30 IST. Problem #1 closed automatically.

🧩 Workflow: Invoice Sender
🔌 Platform: n8n
❗ Was: External service unavailable · 4 failures
🕒 Affected: 9 Dec 2026, 13:30 IST
🩺 Recovered: Yes - a successful run was recorded at 9 Dec 2026, 13:30 IST.

👉 Nothing urgent. Check whether anything the failed runs should have done still needs doing.

🔎 Full details: https://reliability-monitor.onrender.com/#/incidents/1
⚙️ Open the run in n8n: https://pemptest9.app.n8n.cloud/workflow/wf-invoice/executions/1005
━━━━━━━━━━━━━━━━━━
#problem1 · Reliability Monitor
```

### N6b · Timestamp honesty: Failed Error Trigger payload with `stoppedAt: null` preserves unknown duration (`durationMs: null`)

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-invoice",
    "name": "Invoice Sender"
  },
  "execution": {
    "id": "1006",
    "status": "error",
    "startedAt": "2026-12-09T08:10:00.000Z",
    "stoppedAt": null,
    "error": {
      "message": "HTTP 503 Service Unavailable"
    }
  }
}
```

**Result stored:** `status = "FAILED"`, `startedAt = "2026-12-09T08:10:00.000Z"`, `completedAt = null`, `durationMs = null` (`isDelayed = false`; does not fabricate `0 ms` duration).

**Telegram:** no new message sent (`1` failure below threshold `3`).

### D1 · Delay threshold: A run that took 620 s (threshold 300 s)

**Request:** `POST /webhooks/n8n` with header `x-webhook-secret: <configured secret>`

```json
{
  "workflow": {
    "id": "wf-report",
    "name": "Nightly Sales Report"
  },
  "execution": {
    "id": "2001",
    "status": "success",
    "startedAt": "2026-12-09T07:50:13.000Z",
    "stoppedAt": "2026-12-09T08:00:33.000Z"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "SUCCESS",
  "isDelayed": true,
  "failureIncidentId": null,
  "failureIncidentSeverity": null,
  "delayIncidentId": 2,
  "resolvedIncidentIds": []
}
```

**Telegram alert sent** (buttons: 🔎 Open problem, ⚙️ Open in n8n):

```text
🐢 RUNNING LATE · check it soon
━━━━━━━━━━━━━━━━━━
⚡ TL;DR: "Nightly Sales Report" (n8n) is running slower than expected (1 slow run). Not resolved yet.

🧩 Workflow: Nightly Sales Report
🔌 Platform: n8n
❗ Problem: Running slower than expected
📍 Step: not reported by n8n
⚠️ Urgency: Medium · a run is slower than expected
🕒 Seen: 9 Dec 2026, 13:30 IST · 1 slow run

💬 What happened
The automation was delayed: a run took longer than expected to finish, or has not reported finishing yet.

📉 What it means
Results from this automation may arrive late or not at all for the delayed run.

🛠 Do this next
1. Open the workflow in n8n and check whether the run is stuck on a step, for example waiting for an external service.

🔁 Retry: None planned.
🩺 Fixed? Not yet. You'll get a ✅ message when a run succeeds.

🔎 Full details: https://reliability-monitor.onrender.com/#/incidents/2
⚙️ Open the run in n8n: https://pemptest9.app.n8n.cloud/workflow/wf-report/executions/2001
🤖 Want an AI agent to fix it? Open the problem and press “Copy for AI agent”.
━━━━━━━━━━━━━━━━━━
#problem2 · Reliability Monitor
```

### Z1 · Zapier repeated failure: Failure 1 of 3 (error text contains a password)

**Request:** `POST /webhooks/zapier` with header `x-webhook-secret: <configured secret>`

```json
{
  "zap": {
    "id": "zap-crm",
    "title": "CRM Lead Sync"
  },
  "attempt": {
    "id": "att-1",
    "status": "failed",
    "startedAt": "2026-12-09T08:00:29.000Z",
    "completedAt": "2026-12-09T08:00:33.000Z"
  },
  "error": {
    "message": "HTTP 500 from CRM API, password=hunter2-SYNTHETIC"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 3,
  "failureIncidentSeverity": "DEGRADED",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Telegram:** no message sent for this event.

### Z2 · Zapier repeated failure: Failure 2 of 3

**Request:** `POST /webhooks/zapier` with header `x-webhook-secret: <configured secret>`

```json
{
  "zap": {
    "id": "zap-crm",
    "title": "CRM Lead Sync"
  },
  "attempt": {
    "id": "att-2",
    "status": "failed",
    "startedAt": "2026-12-09T08:00:29.000Z",
    "completedAt": "2026-12-09T08:00:33.000Z"
  },
  "error": {
    "message": "HTTP 500 from CRM API, password=hunter2-SYNTHETIC"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 3,
  "failureIncidentSeverity": "DEGRADED",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Telegram:** no message sent for this event.

### Z3 · Zapier repeated failure: Failure 3 of 3: alert

**Request:** `POST /webhooks/zapier` with header `x-webhook-secret: <configured secret>`

```json
{
  "zap": {
    "id": "zap-crm",
    "title": "CRM Lead Sync"
  },
  "attempt": {
    "id": "att-3",
    "status": "failed",
    "startedAt": "2026-12-09T08:00:29.000Z",
    "completedAt": "2026-12-09T08:00:33.000Z"
  },
  "error": {
    "message": "HTTP 500 from CRM API, password=hunter2-SYNTHETIC"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "FAILED",
  "isDelayed": false,
  "failureIncidentId": 3,
  "failureIncidentSeverity": "CRITICAL",
  "delayIncidentId": null,
  "resolvedIncidentIds": []
}
```

**Telegram alert sent** (buttons: 🔎 Open problem, ⚙️ Open Zapier):

```text
🚨 WORKFLOW FAILED · needs you
━━━━━━━━━━━━━━━━━━
⚡ TL;DR: "CRM Lead Sync" (Zapier) failed 3 times. Not fixed yet.

🧩 Workflow: CRM Lead Sync
🔌 Platform: Zapier
❗ Problem: External service error
📍 Step: not reported by Zapier
🔥 Urgency: High · it failed repeatedly in a short time
🕒 Seen: 9 Dec 2026, 13:30 IST · 3 failures

💬 What happened
An external service the automation depends on had an internal problem and returned a server error (HTTP 5xx). Error reported: "HTTP 500 from CRM API, password=[REDACTED]"

📉 What it means
The failed runs did not finish, so anything this automation normally creates, updates, or sends during those runs may be missing.

🛠 Do this next
1. Open the Zap in Zapier and look at the step that calls that service. Check the service's status page, then run the workflow again once it is working.

🔁 Retry: Automatic retry is not set up for this workflow.
🩺 Fixed? Not yet. You'll get a ✅ message when a run succeeds.

🔎 Full details: https://reliability-monitor.onrender.com/#/incidents/3
⚙️ Open Zap runs in Zapier: https://zapier.com/app/history
🤖 Want an AI agent to fix it? Open the problem and press “Copy for AI agent”.
━━━━━━━━━━━━━━━━━━
#problem3 · Reliability Monitor
```

### Z4 · Recovery: A successful Zap run closes the incident

**Request:** `POST /webhooks/zapier` with header `x-webhook-secret: <configured secret>`

```json
{
  "zap": {
    "id": "zap-crm",
    "title": "CRM Lead Sync"
  },
  "attempt": {
    "id": "att-4",
    "status": "success",
    "startedAt": "2026-12-09T08:00:31.000Z",
    "completedAt": "2026-12-09T08:00:33.000Z"
  }
}
```

**Response:** HTTP 201

```json
{
  "accepted": true,
  "duplicate": false,
  "status": "SUCCESS",
  "isDelayed": false,
  "failureIncidentId": null,
  "failureIncidentSeverity": null,
  "delayIncidentId": null,
  "resolvedIncidentIds": [
    3
  ]
}
```

**Telegram alert sent** (buttons: 🔎 Open problem, ⚙️ Open Zapier):

```text
✅ FIXED · working again
━━━━━━━━━━━━━━━━━━
⚡ TL;DR: "CRM Lead Sync" (Zapier) ran successfully at 9 Dec 2026, 13:30 IST. Problem #3 closed automatically.

🧩 Workflow: CRM Lead Sync
🔌 Platform: Zapier
❗ Was: External service error · 3 failures
🕒 Affected: 9 Dec 2026, 13:30 IST
🩺 Recovered: Yes - a successful run was recorded at 9 Dec 2026, 13:30 IST.

👉 Nothing urgent. Check whether anything the failed runs should have done still needs doing.

🔎 Full details: https://reliability-monitor.onrender.com/#/incidents/3
⚙️ Open Zap runs in Zapier: https://zapier.com/app/history
━━━━━━━━━━━━━━━━━━
#problem3 · Reliability Monitor
```


### Retry totals

4 retry callbacks were sent in total, at most one per failed execution, each marked `retryAttemptNumber 1 of maxAttempts 2`. The monitor never closes an incident because of a retry: only a successful run closes it (see N6).


### Leak check

Planted values searched for in every outgoing Telegram message and retry call: JWT, `sk_live_…` key, email, phone, password. Found: **0** (none).
