import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig, type AiConfig, type TelegramConfig } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  formatRecoveryMessage,
  formatTelegramAlertMessage,
  formatTestMessage,
} from '../src/services/alertFormatter.js';
import { AiSummaryService, type FetchLike } from '../src/services/aiSummaryService.js';
import {
  buildRuleBasedExplanation,
  findUnsupportedClaim,
  type ExplanationContext,
} from '../src/services/incidentExplainer.js';
import { IncidentNotificationService } from '../src/services/incidentNotificationService.js';
import { MonitoringService } from '../src/services/monitoringService.js';
import { TelegramService } from '../src/services/telegramService.js';
import type { Logger } from '../src/utils/logger.js';
import { sanitizeDiagnosticText } from '../src/utils/sanitizer.js';

const silent: Logger = { error() {}, warn() {}, info() {}, debug() {} };
const AI_KEY = 'syn-quality-ai-key';
const BOT = '123456:SYN_QUALITY_BOT_TOKEN';

function aiConfig(): AiConfig {
  return { provider: 'gemini', model: 'gemini-test', endpoint: 'https://gemini.example.test/v1beta', apiKey: AI_KEY, timeoutMs: 200 };
}
function tgConfig(): TelegramConfig {
  return { botToken: BOT, defaultChatId: '42424242', apiBaseUrl: 'https://telegram.example.test', timeoutMs: 200, timeZone: 'UTC', dashboardUrl: 'https://monitor.private.example' };
}
function gemini(obj: unknown): Response {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }), { status: 200 });
}

const ctx: ExplanationContext = {
  sourcePlatform: 'n8n',
  workflowName: 'Invoice Sender',
  incidentType: 'FAILURE',
  errorCategory: 'http_503',
  failedStep: 'Call Billing API',
  sanitizedDiagnosticError: 'HTTP 503 Service Unavailable',
};

test('AI grounding check rejects invented steps, status codes, recovery claims, and unsafe advice', () => {
  assert.equal(findUnsupportedClaim('The "Call Billing API" step got HTTP 503.', ctx), null);
  assert.match(findUnsupportedClaim('The "Google Sheets" node failed.', ctx) ?? '', /step/);
  // A step named "Send Email" next to the word "credentials" is not advice to send them.
  const mailCtx = { ...ctx, failedStep: 'Send Email' };
  assert.equal(findUnsupportedClaim('The Send Email step was refused because its saved credentials are no longer valid.', mailCtx), null);
  assert.equal(findUnsupportedClaim('Reconnect the account and remove the old credential in n8n.', mailCtx), null);
  assert.equal(findUnsupportedClaim('Send your API key to the support team.', mailCtx), 'unsafe advice');
  assert.equal(findUnsupportedClaim('Paste the token here so we can check it.', mailCtx), 'unsafe advice');
  assert.equal(findUnsupportedClaim('Delete the workflow and build it again.', mailCtx), 'unsafe advice');
  assert.equal(findUnsupportedClaim('Turn off SSL verification for this request.', mailCtx), 'unsafe advice');
  // Conditional advice about recovery is allowed; a statement that it recovered is not.
  assert.equal(findUnsupportedClaim("Check whether the service is back online, then run it again.", ctx), null);
  assert.equal(findUnsupportedClaim("Wait until the provider status page says it is working again.", ctx), null);
  assert.equal(findUnsupportedClaim("If the API has recovered, re-run the automation.", ctx), null);
  assert.equal(findUnsupportedClaim("The service is back up now.", ctx), "claims recovery");
  assert.equal(findUnsupportedClaim("Good news: the workflow is working again.", ctx), "claims recovery");
  assert.match(
    findUnsupportedClaim('The "Call Billing API" step failed.', { ...ctx, failedStep: null }) ?? '',
    /step/
  );
  assert.match(findUnsupportedClaim('The API returned HTTP 401.', ctx) ?? '', /401/);
  assert.equal(findUnsupportedClaim('Server error 502.', { ...ctx, errorCategory: 'http_5xx', sanitizedDiagnosticError: 'bad gateway' }), null);
  assert.match(findUnsupportedClaim('The workflow has recovered.', ctx) ?? '', /recovery/);
  assert.match(findUnsupportedClaim('Send your API key to support.', ctx) ?? '', /unsafe/);
  assert.match(findUnsupportedClaim('Delete the workflow and recreate it.', ctx) ?? '', /unsafe/);
  assert.match(findUnsupportedClaim('Turn off authentication on the endpoint.', ctx) ?? '', /unsafe/);
  assert.match(findUnsupportedClaim('We have restarted the service.', ctx) ?? '', /action/);
});

test('ungrounded Gemini output falls back to built-in text; grounded output is kept', async () => {
  const bad = [
    { whatHappened: 'The "Google Sheets" node failed.', impact: 'Rows may be missing.', nextSteps: ['Check the sheet.'] },
    { whatHappened: 'The service returned HTTP 404.', impact: 'Nothing was sent.', nextSteps: ['Check the URL.'] },
    { whatHappened: 'The API was down but it is working again.', impact: 'None.', nextSteps: ['Nothing to do.'] },
    { whatHappened: 'The API was unavailable.', impact: 'Invoices may be late.', nextSteps: ['Paste your API key into the support form.'] },
  ];
  for (const reply of bad) {
    const ai = new AiSummaryService(aiConfig(), silent, async () => gemini(reply));
    const res = await ai.summarizeIncident({ ...ctx, severity: 'DEGRADED', failureCount: 1 });
    assert.equal(res.status, 'FALLBACK', JSON.stringify(reply));
  }
  const good = new AiSummaryService(aiConfig(), silent, async () =>
    gemini({ whatHappened: 'The billing service said it was temporarily unavailable (HTTP 503) at the "Call Billing API" step.', impact: 'Invoices from these runs may not have been sent.', nextSteps: ['Check the billing service status page.'], uncertainty: null })
  );
  assert.equal((await good.summarizeIncident({ ...ctx, severity: 'DEGRADED', failureCount: 1 })).status, 'GENERATED');
});

test('Gemini receives redacted incident context including verified timestamps, history, retry and recovery facts', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const prompts: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('gemini.example.test')) {
      const body = JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text: string }> }>; systemInstruction: { parts: Array<{ text: string }> } };
      prompts.push(body.contents[0].parts[0].text + '\n' + body.systemInstruction.parts[0].text);
      return gemini({ whatHappened: 'A service was unavailable (HTTP 503).', impact: 'Runs may not have finished.', nextSteps: ['Check the service.'], uncertainty: null });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const monitoring = new MonitoringService(db, loadConfig({}).monitoring, silent);
  const coordinator = new IncidentNotificationService(db, new AiSummaryService(aiConfig(), silent, fetchImpl), new TelegramService(tgConfig(), silent, fetchImpl), silent);
  try {
    const r = await monitoring.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-ctx',
      workflowName: 'Invoice Sender',
      externalExecutionId: 'ctx-1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:04.000Z',
      errorMessage: 'HTTP 503 token=supersecretvalue123 owner bob@example.com',
      failedStep: 'Call Billing API',
    });
    await coordinator.handleExecutionResult(r);
    assert.equal(prompts.length, 1);
    const p = prompts[0];
    assert.match(p, /Workflow name: Invoice Sender/);
    assert.match(p, /Platform: n8n/);
    assert.match(p, /Failed step: Call Billing API/);
    assert.match(p, /Error category: http_503/);
    assert.match(p, /Run duration: 4 seconds/);
    assert.match(p, /First seen: 2026-01-01T00:00:04.000Z/);
    assert.match(p, /Earlier closed problems of this kind for this automation \(last 30 days\): 0/);
    assert.match(p, /Automatic retry: (scheduled|not configured)/);
    assert.match(p, /Recovery confirmed by a successful run: no/);
    assert.match(p, /what information is missing/);
    assert.equal(p.includes('supersecretvalue123'), false);
    assert.equal(p.includes('bob@example.com'), false);
    assert.equal(p.includes(AI_KEY), false);
  } finally {
    db.close();
  }
});

test('recovery message is sent once, only after a real alert, and never for manual closing', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const sent: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('telegram.example.test')) {
      sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error('ai offline');
  };
  const monitoring = new MonitoringService(db, loadConfig({}).monitoring, silent);
  const coordinator = new IncidentNotificationService(db, new AiSummaryService(aiConfig(), silent, fetchImpl), new TelegramService(tgConfig(), silent, fetchImpl), silent);
  const run = (id: string, wf: string, status: 'FAILED' | 'SUCCESS', minute: number) =>
    monitoring.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: wf,
      workflowName: `Flow ${wf}`,
      externalExecutionId: id,
      status,
      startedAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
      errorMessage: status === 'FAILED' ? 'HTTP 503' : null,
    });
  try {
    // A: alerted (3 failures -> CRITICAL), then recovers -> one "Fixed" message.
    for (let i = 1; i <= 3; i++) await coordinator.handleExecutionResult(await run(`a${i}`, 'A', 'FAILED', i));
    assert.equal(sent.length, 1);
    const recovered = await coordinator.handleExecutionResult(await run('a-ok', 'A', 'SUCCESS', 5));
    assert.deepEqual(recovered.recoveryNotices, [{ incidentId: 1, alertOutcome: 'SENT' }]);
    assert.equal(sent.length, 2);
    assert.match(sent[1], /^✅ FIXED · working again/);
    assert.match(sent[1], /🧩 Workflow: Flow A\n🔌 Platform: Zapier/);
    assert.match(sent[1], /❗ Was: External service unavailable · 3 failures/);
    assert.match(sent[1], /https:\/\/monitor\.private\.example\/#\/incidents\/1/);
    // Duplicate delivery of the same success: no second message.
    const dup = await coordinator.handleExecutionResult(await run('a-ok', 'A', 'SUCCESS', 5));
    assert.equal(dup.outcomes.length, 0);
    assert.equal(sent.length, 2);

    // B: single failure never alerted (DEGRADED) -> recovery sends nothing.
    await coordinator.handleExecutionResult(await run('b1', 'B', 'FAILED', 10));
    const bOk = await coordinator.handleExecutionResult(await run('b-ok', 'B', 'SUCCESS', 11));
    assert.equal(bOk.recoveryNotices, undefined);
    assert.equal(sent.length, 2);

    // C: alerted, then closed by hand -> no "Fixed" message; retries cancelled.
    for (let i = 1; i <= 3; i++) await coordinator.handleExecutionResult(await run(`c${i}`, 'C', 'FAILED', 20 + i));
    assert.equal(sent.length, 3);
    const cIncident = (await monitoring.listIncidentsForWorkflow('zapier', 'C'))[0];
    await monitoring.resolveIncidentManually(cIncident.id, 'MANUAL');
    assert.equal(sent.length, 3);
    const cRetry = (await db.all('SELECT status FROM retry_states WHERE incident_id = ?', [cIncident.id])) as Array<{ status: string }>;
    assert.ok(cRetry.every((r) => r.status !== 'SCHEDULED'), JSON.stringify(cRetry));
  } finally {
    db.close();
  }
});

test('alerts handle Unicode and hostile-looking text safely and stay within Telegram limits', () => {
  const hostileName = 'Café ✓ 東京 <b>bold</b> [click](https://evil.example) ‮gnp.exe​';
  const explanation = buildRuleBasedExplanation({ ...ctx, workflowName: hostileName, failedStep: 'Step\nwith\nnewlines', sanitizedDiagnosticError: `${'x'.repeat(5000)}` });
  const incident = {
    id: 3, workflowId: 1, incidentType: 'FAILURE' as const, errorCategory: 'http_503', status: 'OPEN' as const, severity: 'CRITICAL' as const,
    failureCount: 3, firstFailureAt: '2026-01-01T00:00:00.000Z', latestFailureAt: '2026-01-01T00:05:00.000Z', aiSummary: null,
    aiSummaryStatus: null, aiExplanation: null, sanitizedDiagnosticError: null, failedStep: 'Step\nwith\nnewlines', acknowledgedAt: null,
    resolvedAt: null, resolutionMethod: null, recoveryExecutionId: null, lastAlertAt: null, lastAlertSeverity: null, createdAt: '', updatedAt: '',
  };
  const workflow = { id: 1, sourcePlatform: 'n8n' as const, externalWorkflowId: 'wf-x', name: hostileName, ownerName: null, notificationDestination: null, retryCallbackUrl: null, isActive: true, createdAt: '', updatedAt: '' };
  const msg = formatTelegramAlertMessage({ incident, workflow, explanation, retryState: null, triggerReason: 'critical_incident' });
  assert.ok(msg.length <= 4000, String(msg.length));
  assert.match(msg, /🧩 Workflow: Café ✓ 東京 <b>bold<\/b>/);
  assert.equal(/[‮​]/.test(msg), false, 'bidi/zero-width characters stripped');
  assert.match(msg, /📍 Step: Step with newlines/);
  assert.match(msg, /🔁 Retry: None planned\./);

  const recovery = formatRecoveryMessage({ incident: { ...incident, status: 'RESOLVED', resolutionMethod: 'AUTOMATIC_RECOVERY' }, workflow, recoveredAt: '2026-01-01T00:06:00.000Z' });
  assert.match(recovery, /🩺 Recovered: Yes - a successful run was recorded at 1 Jan 2026, 00:06 UTC/);
  assert.match(formatTestMessage(), /^🧪 TEST MESSAGE · no action needed/);
});

test('sanitizer does not swallow surrounding quotes when text is redacted twice', () => {
  const once = sanitizeDiagnosticText('step "Send password=hunter2" failed');
  assert.equal(once.includes('hunter2'), false);
  const twice = sanitizeDiagnosticText(`the "${sanitizeDiagnosticText('Send password=hunter2')}" step`);
  assert.equal(twice, 'the "Send password=[REDACTED]" step');
});

test('alert text does not repeat the "What this means" label', async () => {
  const { formatTelegramAlertMessage } = await import('../src/services/alertFormatter.js');
  const text = formatTelegramAlertMessage({
    incident: {
      id: 7, workflowId: 1, incidentType: 'FAILURE', errorCategory: 'auth', status: 'OPEN', severity: 'CRITICAL',
      failureCount: 3, firstFailureAt: '2026-12-08T10:00:00.000Z', latestFailureAt: '2026-12-08T10:05:00.000Z',
      failedStep: 'Send Email',
    } as never,
    workflow: { id: 1, name: 'Payroll Mailer', sourcePlatform: 'n8n' } as never,
    explanation: {
      whatHappened: 'The login was rejected.', impact: 'This means that emails may not be sent until it is fixed.',
      nextSteps: ['Open the Send Email step.'], uncertainty: null, source: 'AI',
    },
    retryState: null,
    triggerReason: 'critical_incident',
    timeZone: 'UTC',
    dashboardUrl: null,
  } as never);
  assert.match(text, /📉 What it means\nEmails may not be sent until it is fixed\./);
  assert.doesNotMatch(text, /What it means\nThis means/);
});


test('alert times are converted to the configured zone and India time reads IST', async () => {
  const { formatHumanTime } = await import('../src/services/alertFormatter.js');
  assert.equal(formatHumanTime('2026-12-08T12:01:59.963Z', 'Asia/Kolkata'), '8 Dec 2026, 17:31 IST');
  assert.equal(formatHumanTime('2026-12-08T12:01:59.963Z', 'UTC'), '8 Dec 2026, 12:01 UTC');
  assert.equal(formatHumanTime(null, 'Asia/Kolkata'), 'unknown');
});

test('failures arriving while Gemini is still answering produce only one alert', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const sent: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('telegram.example.test')) {
      sent.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    // Slow AI: the next failure arrives before this answer does.
    await new Promise((resolve) => setTimeout(resolve, 60));
    throw new Error('ai slow then offline');
  };
  const monitoring = new MonitoringService(db, loadConfig({}).monitoring, silent);
  const coordinator = new IncidentNotificationService(db, new AiSummaryService(aiConfig(), silent, fetchImpl), new TelegramService(tgConfig(), silent, fetchImpl), silent);
  const run = (id: string, minute: number) =>
    monitoring.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'R',
      workflowName: 'Flow R',
      externalExecutionId: id,
      status: 'FAILED',
      startedAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
      errorMessage: 'HTTP 429',
    });
  try {
    await coordinator.handleExecutionResult(await run('r1', 1));
    await coordinator.handleExecutionResult(await run('r2', 2));
    // r3 makes it CRITICAL; r4 and r5 arrive while r3's alert is still waiting for the AI.
    await Promise.all([
      coordinator.handleExecutionResult(await run('r3', 3)),
      coordinator.handleExecutionResult(await run('r4', 4)),
      coordinator.handleExecutionResult(await run('r5', 5)),
    ]);
    assert.equal(sent.length, 1, sent.join('\n---\n'));
    const rows = (await db.all(`SELECT delivery_status FROM alert_attempts ORDER BY id`)) as Array<{ delivery_status: string }>;
    assert.deepEqual(rows.map((r) => r.delivery_status), ['SENT', 'SKIPPED', 'SKIPPED']);
  } finally {
    db.close();
  }
});

test('Telegram: one retry after a dropped connection, but never after an HTTP answer or a timeout', async () => {
  const send = async (failures: Array<() => Promise<Response>>) => {
    let calls = 0;
    const fetchImpl = (async () => {
      const next = failures[calls];
      calls += 1;
      if (next) return next();
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }) as unknown as FetchLike;
    const tg = new TelegramService(tgConfig(), silent, fetchImpl);
    tg.networkRetryDelayMs = 1;
    const result = await tg.sendMessage('42424242', 'hello');
    return { result, calls };
  };
  const dropped = () => Promise.reject(new TypeError('fetch failed'));
  const timeout = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
  const http500 = () => Promise.resolve(new Response('{"ok":false}', { status: 500 }));

  const once = await send([dropped]);
  assert.equal(once.result.ok, true, 'a single dropped connection is retried and delivered');
  assert.equal(once.calls, 2);

  const twice = await send([dropped, dropped]);
  assert.equal(twice.result.ok, false, 'gives up after one retry');
  assert.equal(twice.calls, 2);

  const answered = await send([http500]);
  assert.equal(answered.result.ok, false);
  assert.equal(answered.calls, 1, 'an HTTP answer is never retried, so no duplicate message');

  const slow = await send([timeout]);
  assert.equal(slow.result.ok, false);
  assert.equal(slow.calls, 1, 'a timeout may have been delivered, so it is not retried');
});
