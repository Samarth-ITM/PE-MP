import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig, type AiConfig, type TelegramConfig } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrations.js';
import { mapN8nPayloadToExecutionInput } from '../src/integrations/n8nAdapter.js';
import { mapZapierPayloadToExecutionInput } from '../src/integrations/zapierAdapter.js';
import {
  describeIncidentState,
  formatTelegramAlertMessage,
} from '../src/services/alertFormatter.js';
import { AiSummaryService, type FetchLike } from '../src/services/aiSummaryService.js';
import { buildRuleBasedExplanation } from '../src/services/incidentExplainer.js';
import { IncidentNotificationService } from '../src/services/incidentNotificationService.js';
import { MonitoringService } from '../src/services/monitoringService.js';
import { TelegramService } from '../src/services/telegramService.js';
import type { IncidentRecord, WorkflowRecord } from '../src/types/monitoring.js';
import type { Logger } from '../src/utils/logger.js';

const AI_KEY = 'syn-plain-ai-key-123';
const BOT_TOKEN = '123456:SYN_PLAIN_BOT_TOKEN';
const CHAT_ID = '555000111';
const N8N_SECRET = 'syn-plain-n8n-secret';
const ZAPIER_SECRET = 'syn-plain-zapier-secret';

function makeLogger(): { logger: Logger; text: () => string } {
  const entries: unknown[] = [];
  const push = (level: string) => (message: string, meta?: Record<string, unknown>) => {
    entries.push({ level, message, meta });
  };
  return {
    logger: { error: push('error'), warn: push('warn'), info: push('info'), debug: push('debug') },
    text: () => JSON.stringify(entries),
  };
}

function geminiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'gemini',
    model: 'gemini-test',
    endpoint: 'https://gemini.example.test/v1beta',
    apiKey: AI_KEY,
    timeoutMs: 200,
    ...overrides,
  };
}

function telegramConfig(overrides: Partial<TelegramConfig> = {}): TelegramConfig {
  return {
    botToken: BOT_TOKEN,
    defaultChatId: CHAT_ID,
    apiBaseUrl: 'https://telegram.example.test',
    timeoutMs: 200,
    timeZone: 'UTC',
    dashboardUrl: null,
    ...overrides,
  };
}

function geminiReply(text: string): Response {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const sampleInput = {
  sourcePlatform: 'n8n' as const,
  workflowName: 'Invoice Sender',
  incidentType: 'FAILURE' as const,
  errorCategory: 'http_503',
  severity: 'DEGRADED' as const,
  failureCount: 1,
  sanitizedDiagnosticError: 'HTTP 503 Service Unavailable',
  failedStep: 'Call Billing API',
};

test('n8n Error Trigger and Zapier payloads capture the failed step when reported', () => {
  const n8n = mapN8nPayloadToExecutionInput({
    workflow: { id: 'wf-1', name: 'Invoice Sender' },
    execution: {
      id: 'e-1',
      status: 'error',
      startedAt: '2026-01-01T10:00:00.000Z',
      lastNodeExecuted: 'Last Node',
      error: { message: 'HTTP 503', node: { name: 'Call Billing API', type: 'n8n-nodes-base.httpRequest' } },
    },
  });
  assert.equal(n8n.failedStep, 'Call Billing API');

  const n8nSuccess = mapN8nPayloadToExecutionInput({
    workflowId: 'wf-1',
    workflowName: 'Invoice Sender',
    executionId: 'e-2',
    status: 'success',
    startedAt: '2026-01-01T10:00:00.000Z',
    lastNodeExecuted: 'Done',
  });
  assert.equal(n8nSuccess.failedStep, null);

  const zap = mapZapierPayloadToExecutionInput({
    zap: { id: 'z-1', title: 'Lead Router' },
    attempt: { id: 'a-1', status: 'halted', startedAt: '2026-01-01T10:00:00.000Z' },
    failed_step: 'Create HubSpot Contact token=abc123secret',
    error: { message: 'HTTP 401 Unauthorized' },
  });
  assert.equal(zap.failedStep?.includes('abc123secret'), false);
  assert.match(zap.failedStep ?? '', /Create HubSpot Contact/);

  // An unusable optional field is ignored rather than rejecting the event.
  const zapOdd = mapZapierPayloadToExecutionInput({
    zapId: 'z-1',
    zapName: 'Lead Router',
    attemptId: 'a-2',
    status: 'failed',
    startedAt: '2026-01-01T10:00:00.000Z',
    failedStep: 42,
  });
  assert.equal(zapOdd.failedStep, null);
});

test('Gemini structured output is validated and uses workflow context', async () => {
  const { logger, text: logText } = makeLogger();
  let requestBody = '';
  const fetchOk: FetchLike = async (_url, init) => {
    requestBody = String(init?.body ?? '');
    return geminiReply(
      JSON.stringify({
        whatHappened: 'The "Call Billing API" step could not reach the billing service, which said it was temporarily unavailable (HTTP 503).',
        impact: 'Invoices from this run may not have been sent.',
        nextSteps: ['Check the billing service status page.', 'Open the run in n8n and retry the "Call Billing API" step.', 'Extra step ignored'],
        uncertainty: null,
      })
    );
  };
  const ai = new AiSummaryService(geminiConfig(), logger, fetchOk);
  const res = await ai.summarizeIncident(sampleInput);
  assert.equal(res.status, 'GENERATED');
  assert.equal(res.explanation.source, 'AI');
  assert.equal(res.explanation.nextSteps.length, 2);
  assert.match(res.summary, /HTTP 503/);

  const body = JSON.parse(requestBody) as {
    generationConfig: { responseMimeType: string };
    contents: Array<{ parts: Array<{ text: string }> }>;
  };
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  const prompt = body.contents[0].parts[0].text;
  assert.match(prompt, /Workflow name: Invoice Sender/);
  assert.match(prompt, /Platform: n8n/);
  assert.match(prompt, /Failed step: Call Billing API/);
  assert.equal(logText().includes(AI_KEY), false);
});

test('Gemini malformed, incomplete, false-claim, or timed-out output falls back to useful rules', async () => {
  const { logger } = makeLogger();
  const cases: Array<{ name: string; fetchImpl: FetchLike }> = [
    { name: 'malformed json', fetchImpl: async () => geminiReply('{"whatHappened": "oops"') },
    { name: 'missing fields', fetchImpl: async () => geminiReply('{"whatHappened": "Something failed."}') },
    {
      name: 'claims it fixed things',
      fetchImpl: async () =>
        geminiReply(
          JSON.stringify({
            whatHappened: 'The API was down.',
            impact: 'Nothing was sent.',
            nextSteps: ['I have restarted the workflow for you.'],
            uncertainty: null,
          })
        ),
    },
    { name: 'markup dump', fetchImpl: async () => geminiReply('<html>error</html>') },
    { name: 'no candidates', fetchImpl: async () => new Response('{}', { status: 200 }) },
    {
      name: 'timeout',
      fetchImpl: async () => {
        const err = new Error('timed out');
        err.name = 'TimeoutError';
        throw err;
      },
    },
  ];

  for (const c of cases) {
    const ai = new AiSummaryService(geminiConfig(), logger, c.fetchImpl);
    const res = await ai.summarizeIncident(sampleInput);
    assert.equal(res.status, 'FALLBACK', c.name);
    assert.equal(res.explanation.source, 'RULES', c.name);
    assert.match(res.explanation.whatHappened, /temporarily unavailable/, c.name);
    assert.match(res.explanation.whatHappened, /"Call Billing API" step/, c.name);
    assert.match(res.explanation.nextSteps[0], /Open the workflow in n8n/, c.name);
  }
});

test('rule-based explanations handle missing context, Zapier wording, and delays', () => {
  const sparse = buildRuleBasedExplanation({
    sourcePlatform: 'zapier',
    workflowName: 'Lead Router',
    incidentType: 'FAILURE',
    errorCategory: 'general_failure',
    failedStep: null,
    sanitizedDiagnosticError: null,
  });
  assert.match(sparse.whatHappened, /stopped with an error/);
  assert.match(sparse.nextSteps[0], /Open the failed run in Zapier/);
  assert.match(sparse.uncertainty ?? '', /exact cause is unknown/);

  const delay = buildRuleBasedExplanation({
    sourcePlatform: 'n8n',
    workflowName: 'Nightly Export',
    incidentType: 'DELAY',
    errorCategory: 'execution_delay',
    failedStep: null,
    sanitizedDiagnosticError: null,
    delayThresholdSeconds: 300,
  });
  assert.match(delay.whatHappened, /limit is 5 minutes/);
  assert.match(delay.impact, /late/);
});

function makeIncident(overrides: Partial<IncidentRecord> = {}): IncidentRecord {
  return {
    id: 7,
    workflowId: 1,
    incidentType: 'FAILURE',
    errorCategory: 'http_503',
    status: 'OPEN',
    severity: 'CRITICAL',
    failureCount: 3,
    firstFailureAt: '2026-01-01T10:00:00.000Z',
    latestFailureAt: '2026-01-01T10:05:00.000Z',
    aiSummary: null,
    aiSummaryStatus: null,
    aiExplanation: null,
    sanitizedDiagnosticError: 'HTTP 503',
    failedStep: 'Call Billing API',
    acknowledgedAt: null,
    resolvedAt: null,
    resolutionMethod: null,
    recoveryExecutionId: null,
    lastAlertAt: null,
    lastAlertSeverity: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:05:00.000Z',
    ...overrides,
  };
}

const workflow: WorkflowRecord = {
  id: 1,
  sourcePlatform: 'n8n',
  externalWorkflowId: 'wf-internal-id',
  name: 'Invoice Sender',
  ownerName: null,
  notificationDestination: null,
  retryCallbackUrl: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

test('alert and status text distinguish scheduled or sent retries from verified recovery', () => {
  const scheduled = describeIncidentState(
    { status: 'OPEN' },
    { status: 'SCHEDULED', scheduledRetryAt: '2026-01-01T10:06:00.000Z', attemptCount: 0, maxAttempts: 2 },
    'n8n'
  );
  assert.match(scheduled, /Scheduled for 1 Jan 2026, 10:06 UTC \(try 1 of 2\)\. A retry is not a fix/);
  assert.match(scheduled, /No successful recovery has been confirmed yet/);

  const dispatched = describeIncidentState(
    { status: 'ACKNOWLEDGED' },
    { status: 'DISPATCHED', scheduledRetryAt: null, attemptCount: 1, maxAttempts: 2 },
    'n8n'
  );
  assert.match(dispatched, /does not mean it worked/);
  assert.match(dispatched, /No successful recovery has been confirmed yet/);

  const exhausted = describeIncidentState(
    { status: 'OPEN' },
    { status: 'EXHAUSTED', scheduledRetryAt: null, attemptCount: 2, maxAttempts: 2 },
    'n8n'
  );
  assert.match(exhausted, /All 2 automatic retries were used/);

  const message = formatTelegramAlertMessage({
    incident: makeIncident(),
    workflow,
    explanation: buildRuleBasedExplanation({
      sourcePlatform: 'n8n',
      workflowName: workflow.name,
      incidentType: 'FAILURE',
      errorCategory: 'http_503',
      failedStep: 'Call Billing API',
      sanitizedDiagnosticError: 'HTTP 503',
    }),
    retryState: { status: 'SCHEDULED', scheduledRetryAt: '2026-01-01T10:06:00.000Z', attemptCount: 0, maxAttempts: 2 },
    triggerReason: 'critical_incident',
    timeZone: 'Asia/Kolkata',
    dashboardUrl: 'https://monitor.internal.example',
  });
  assert.match(message, /📍 Step: Call Billing API/);
  assert.match(message, /🕒 Seen: 1 Jan 2026, 15:30 → 15:35 IST/);
  assert.match(message, /https:\/\/monitor\.internal\.example\/#\/incidents\/7/);
  assert.equal(message.includes('wf-internal-id'), false);
  assert.equal(message.includes('written by AI'), false);
});

test('long names, long errors, and secrets stay bounded and redacted in alerts and stored data', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger, text: logText } = makeLogger();
  const sent: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('telegram.example.test')) {
      sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    const err = new Error('down');
    err.name = 'TimeoutError';
    throw err;
  };
  const monitoring = new MonitoringService(db, loadConfig({}).monitoring, logger);
  const coordinator = new IncidentNotificationService(
    db,
    new AiSummaryService(geminiConfig(), logger, fetchImpl),
    new TelegramService(telegramConfig(), logger, fetchImpl),
    logger
  );

  const longName = `Very Long Workflow Name ${'x'.repeat(400)}`;
  const longError = `HTTP 503 api_key=sk-livesecretvalue1234567890 contact ops@example.com ${'detail '.repeat(300)}`;
  try {
    for (let i = 1; i <= 3; i++) {
      const r = await monitoring.recordAndEvaluateExecution({
        sourcePlatform: 'zapier',
        externalWorkflowId: 'z-long',
        workflowName: longName,
        externalExecutionId: `long-${i}`,
        status: 'FAILED',
        startedAt: `2026-01-01T00:0${i}:00.000Z`,
        errorMessage: longError,
        failedStep: 'Send Email password=hunter2',
      });
      await coordinator.handleExecutionResult(r);
    }
    assert.equal(sent.length, 1, 'deduplicated to one alert');
    const msg = sent[0];
    assert.ok(msg.length < 3000, `alert length ${msg.length}`);
    for (const secret of ['sk-livesecretvalue', 'ops@example.com', 'hunter2', BOT_TOKEN, AI_KEY]) {
      assert.equal(msg.includes(secret), false, secret);
    }
    assert.match(msg, /· 3 failures/);
    assert.match(msg, /"Send Email password=\[REDACTED\]" step/);
    assert.match(msg, /🧩 Workflow: Very Long Workflow Name x+\.\.\./);

    const stored = JSON.stringify((await db.all('SELECT * FROM incidents'))) +
      JSON.stringify((await db.all('SELECT * FROM executions'))) +
      JSON.stringify((await db.all('SELECT * FROM alert_attempts')));
    for (const secret of ['sk-livesecretvalue', 'ops@example.com', 'hunter2']) {
      assert.equal(stored.includes(secret), false, secret);
    }
    assert.equal(logText().includes(BOT_TOKEN), false);
    assert.equal(logText().includes(AI_KEY), false);
  } finally {
    db.close();
  }
});

test('incident details API exposes failed step and explanation; resolution still requires a success', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = makeLogger();
  const app = await createApp({
    db,
    logger,
    n8nWebhookSecret: N8N_SECRET,
    aiConfig: { provider: 'disabled', model: null, endpoint: null, apiKey: null, timeoutMs: 100 },
    telegramConfig: telegramConfig({ botToken: null, defaultChatId: null }),
  });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  const base = `http://127.0.0.1:${addr.port}`;
  const post = (body: unknown) =>
    fetch(`${base}/webhooks/n8n`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': N8N_SECRET },
      body: JSON.stringify(body),
    });

  try {
    const fail = await post({
      workflow: { id: 'wf-d', name: 'Detail Flow' },
      execution: {
        id: 'd-1',
        status: 'error',
        startedAt: '2026-01-01T00:00:00.000Z',
        error: { message: 'HTTP 503', node: { name: 'Fetch Orders' } },
      },
    });
    assert.equal(fail.status, 201);

    const details = (await (await fetch(`${base}/api/incidents/1`)).json()) as {
      incident: { failedStep: string; status: string; aiExplanation: { source: string; nextSteps: string[] } };
    };
    assert.equal(details.incident.failedStep, 'Fetch Orders');
    assert.equal(details.incident.aiExplanation.source, 'RULES');
    assert.match(details.incident.aiExplanation.nextSteps[0], /"Fetch Orders" step/);
    assert.equal(details.incident.status, 'OPEN');

    const ok = await post({
      workflow: { id: 'wf-d', name: 'Detail Flow' },
      execution: { id: 'd-2', status: 'success', startedAt: '2026-01-01T00:02:00.000Z' },
    });
    assert.equal(ok.status, 201);
    const after = (await (await fetch(`${base}/api/incidents/1`)).json()) as {
      incident: { status: string; resolutionMethod: string };
    };
    assert.equal(after.incident.status, 'RESOLVED');
    assert.equal(after.incident.resolutionMethod, 'AUTOMATIC_RECOVERY');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('setup endpoints report readiness without revealing secrets and rate-limit test sends', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = makeLogger();
  const sent: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('telegram.example.test')) {
      sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return geminiReply(
      JSON.stringify({ whatHappened: 'The service was unavailable (HTTP 503).', impact: 'The run may not have finished.', nextSteps: ['Check the service.'], uncertainty: null })
    );
  };
  const app = await createApp({
    db,
    logger,
    n8nWebhookSecret: N8N_SECRET,
    zapierWebhookSecret: ZAPIER_SECRET,
    aiConfig: geminiConfig(),
    telegramConfig: telegramConfig(),
    fetchImpl,
  });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const statusText = await (await fetch(`${base}/api/setup/status`)).text();
    for (const secret of [AI_KEY, BOT_TOKEN, CHAT_ID, N8N_SECRET, ZAPIER_SECRET]) {
      assert.equal(statusText.includes(secret), false, secret);
    }
    const status = JSON.parse(statusText) as {
      ai: { configured: boolean; model: string };
      telegram: { ready: boolean; botTokenConfigured: boolean };
      n8n: { secretConfigured: boolean; eventsReceived: number };
      zapier: { secretConfigured: boolean };
    };
    assert.equal(status.ai.configured, true);
    assert.equal(status.ai.model, 'gemini-test');
    assert.equal(status.telegram.ready, true);
    assert.equal(status.n8n.secretConfigured, true);
    assert.equal(status.n8n.eventsReceived, 0);

    const tg1 = (await (await fetch(`${base}/api/setup/test-telegram`, { method: 'POST' })).json()) as { ok: boolean };
    assert.equal(tg1.ok, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /TEST MESSAGE/);
    const tg2 = await fetch(`${base}/api/setup/test-telegram`, { method: 'POST' });
    assert.equal(tg2.status, 429);
    assert.equal(sent.length, 1);

    const aiRes = (await (await fetch(`${base}/api/setup/test-ai`, { method: 'POST' })).json()) as {
      ok: boolean;
      sample: { source: string };
    };
    assert.equal(aiRes.ok, true);
    assert.equal(aiRes.sample.source, 'AI');
    assert.equal(((await db.get('SELECT COUNT(*) AS n FROM incidents')) as { n: number }).n, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('config defaults to loopback binding and validates alert presentation settings', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.telegram.timeZone, 'UTC');
  assert.throws(() => loadConfig({ ALERT_TIMEZONE: 'Not/AZone' }), /ALERT_TIMEZONE/);
  assert.throws(() => loadConfig({ DASHBOARD_URL: 'https://user:pass@monitor.example' }), /credentials/);
  assert.equal(loadConfig({ DASHBOARD_URL: 'https://monitor.example/' }).telegram.dashboardUrl, 'https://monitor.example');
});
