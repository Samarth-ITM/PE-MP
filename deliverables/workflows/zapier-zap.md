# Zapier Zap: "DEMO - Reliability Monitor"

Zapier cannot export a Zap as a file on the free plan, so this is the exact setup.

| Step | App and event | Settings |
|---|---|---|
| 1 | Webhooks by Zapier → **Catch Hook** | Receives the result of the automation being monitored (for a demo: `id`, `status`, `errorMessage`). The hook address is private to the account and is not written here. |
| 2 | Webhooks by Zapier → **Custom Request** | Method `POST`. URL `https://reliability-monitor-api.onrender.com/webhooks/zapier`. Headers: `Content-Type: application/json`, `x-webhook-secret: <ZAPIER_WEBHOOK_SECRET from Render>`. Data Pass-Through: False. |

Body of step 2 (fields in `{{ }}` are mapped from step 1 in the Zap editor):

```json
{
  "zap": { "id": "388887125", "title": "DEMO - Reliability Monitor" },
  "attempt": {
    "id": "{{1. Run Id}}",
    "status": "{{1. Status}}",
    "startedAt": "{{Current time: UTC (ISO)}}",
    "completedAt": "{{Current time: UTC (ISO)}}"
  },
  "error": { "message": "{{1. Error Message}}" }
}
```

`status` accepts `success`, `succeeded`, `ok`, `completed` (success); `failed`, `error`, `halted`, `stopped` (failure); `running`, `pending`, `waiting`, `playing` (still running, checked against the delay threshold); `delayed`. The monitor treats a re-delivered attempt with the same id as a duplicate, so Zapier's own replays never create a second alert.

In a real organization, step 2 goes at the end of each Zap (success path) and in the Zap's error handler path (failure path), the same way the n8n Error Trigger workflow reports every n8n failure.
