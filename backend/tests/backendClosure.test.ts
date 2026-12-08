import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import { createBackendRuntime } from '../src/app.js';
import { loadConfig, type RetryConfig } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrations.js';
import type { FetchLike } from '../src/services/aiSummaryService.js';
import { OverdueEvaluationWorker } from '../src/services/overdueWorker.js';
import type { Logger } from '../src/utils/logger.js';

const TEST_N8N_SECRET = 'syn-n8n-closure-secret';
const TEST_AI_KEY = 'syn-ai-closure-key';
const TEST_BOT_TOKEN = '12345:SYN_CLOSURE_BOT_TOKEN';
const TEST_CHAT_ID = '999888777';

function createCapturingLogger(): {
  logger: Logger;
  entries: Array<{ level: string; message: string; meta?: Record<string, unknown> }>;
} {
  const entries: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
  const push = (level: string) => (message: string, meta?: Record<string, unknown>) => {
    entries.push({ level, message, meta });
  };
  return {
    entries,
    logger: {
      error: push('error'),
      warn: push('warn'),
      info: push('info'),
      debug: push('debug'),
    },
  };
}

function makeRetryConfig(): RetryConfig {
  return {
    maxAttempts: 2,
    firstDelayMs: 30_000,
    secondDelayMs: 60_000,
    pollIntervalMs: 50,
    callbackTimeoutMs: 200,
    claimLeaseMs: 30_000,
    callbackUrls: {
      n8n: 'https://callbacks.example.test/n8n/retry',
      zapier: null,
    },
    workflowCallbacks: {},
    callbackSecret: 'syn-callback-secret',
    allowLocalhostCallbacks: false,
  };
}

test('frontend REST API exposes health/latest-status separation, sanitized incident details, and acknowledge/resolve controls', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const defaults = loadConfig({});

  const mockFetch: FetchLike = async (input) => {
    const url = String(input);
    if (url.includes('ai.example.test')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Upstream service returned HTTP 503.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('telegram.example.test')) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const { app, monitoringService, notificationService, retryWorker } = await createBackendRuntime({
    db,
    logger,
    n8nWebhookSecret: TEST_N8N_SECRET,
    aiConfig: {
      provider: 'openai-compatible',
      model: 'test-model',
      endpoint: 'https://ai.example.test/v1/chat/completions',
      apiKey: TEST_AI_KEY,
      timeoutMs: 200,
    },
    telegramConfig: {
      botToken: TEST_BOT_TOKEN,
      defaultChatId: TEST_CHAT_ID,
      apiBaseUrl: 'https://telegram.example.test',
      timeoutMs: 200,
    },
    retryConfig: makeRetryConfig(),
    fetchImpl: mockFetch,
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Seed 19 SUCCESS executions then 1 FAILED execution containing a secret and PII
    for (let i = 1; i <= 19; i++) {
      const ok = await monitoringService.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-api-1',
        workflowName: 'Customer Sync',
        externalExecutionId: `exec-ok-${i}`,
        status: 'SUCCESS',
        startedAt: `2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`,
        durationMs: 400,
        notificationDestination: TEST_CHAT_ID,
      });
      await notificationService.handleExecutionResult(ok);
    }

    const failEval = await monitoringService.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-api-1',
      workflowName: 'Customer Sync',
      externalExecutionId: 'exec-fail-20',
      status: 'FAILED',
      startedAt: '2026-01-01T00:25:00.000Z',
      errorMessage:
        'HTTP 503 failed with api_key=raw_secret_key_xyz for alice@example.com +1-555-123-4567',
      notificationDestination: TEST_CHAT_ID,
    });
    await notificationService.handleExecutionResult(failEval);

    // 1. GET /api/workflows shows 95% success rate, DEGRADED due to active incident, and latestExecutionStatus=FAILED separately
    const wfListRes = await fetch(`${baseUrl}/api/workflows?platform=n8n`);
    assert.equal(wfListRes.status, 200);
    const wfListBody = (await wfListRes.json()) as {
      workflows: Array<{
        workflowId: number;
        healthStatus: string;
        successRate: number;
        latestExecutionStatus: string;
        hasNotificationDestination: boolean;
        notificationDestination?: string;
      }>;
    };
    assert.equal(wfListBody.workflows.length, 1);
    const wf = wfListBody.workflows[0];
    assert.equal(wf.healthStatus, 'DEGRADED');
    assert.equal(wf.successRate, 95);
    assert.equal(wf.latestExecutionStatus, 'FAILED');
    assert.equal(wf.hasNotificationDestination, true);
    assert.equal(wf.notificationDestination, undefined);
    assert.equal(JSON.stringify(wfListBody).includes(TEST_CHAT_ID), false);

    // Single workflow endpoint & invalid/missing errors
    const wfSingleRes = await fetch(`${baseUrl}/api/workflows/${wf.workflowId}`);
    assert.equal(wfSingleRes.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/workflows/9999`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/workflows/abc`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/workflows?platform=other`)).status, 400);

    // 2. GET /api/executions returns sanitized errors and respects filters/limits
    const execRes = await fetch(
      `${baseUrl}/api/executions?workflowId=${wf.workflowId}&status=FAILED&limit=10`
    );
    assert.equal(execRes.status, 200);
    const execBody = (await execRes.json()) as {
      executions: Array<{ sanitizedErrorMessage: string; externalExecutionId: string }>;
    };
    assert.equal(execBody.executions.length, 1);
    assert.equal(execBody.executions[0].externalExecutionId, 'exec-fail-20');
    assert.equal(
      execBody.executions[0].sanitizedErrorMessage.includes('raw_secret_key_xyz'),
      false
    );
    assert.equal(
      execBody.executions[0].sanitizedErrorMessage.includes('alice@example.com'),
      false
    );
    assert.match(execBody.executions[0].sanitizedErrorMessage, /\[REDACTED\]/);

    // 3. GET /api/incidents & GET /api/incidents/:id include AI summary, sanitized error, related executions, retry state
    const incListRes = await fetch(`${baseUrl}/api/incidents?status=OPEN`);
    assert.equal(incListRes.status, 200);
    const incListBody = (await incListRes.json()) as {
      incidents: Array<{ id: number; aiSummary: string }>;
    };
    assert.equal(incListBody.incidents.length, 1);
    const incidentId = incListBody.incidents[0].id;

    const detailsRes = await fetch(`${baseUrl}/api/incidents/${incidentId}`);
    assert.equal(detailsRes.status, 200);
    const detailsText = await detailsRes.text();
    assert.equal(detailsText.includes('raw_secret_key_xyz'), false);
    assert.equal(detailsText.includes('alice@example.com'), false);
    assert.equal(detailsText.includes(TEST_BOT_TOKEN), false);
    assert.equal(detailsText.includes(TEST_CHAT_ID), false);
    const details = JSON.parse(detailsText) as {
      incident: { id: number; aiSummary: string; sanitizedDiagnosticError: string };
      relatedExecutions: Array<{ externalExecutionId: string; associationType: string }>;
      retryState: { status: string } | null;
    };
    assert.equal(details.incident.aiSummary, 'Upstream service returned HTTP 503.');
    assert.match(details.incident.sanitizedDiagnosticError, /\[REDACTED\]/);
    assert.equal(details.relatedExecutions.length, 1);
    assert.equal(details.relatedExecutions[0].externalExecutionId, 'exec-fail-20');
    assert.equal(details.retryState?.status, 'SCHEDULED');

    assert.equal((await fetch(`${baseUrl}/api/incidents/99999`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/incidents/bad`)).status, 400);

    // 4. Acknowledge and manually resolve via HTTP API; manual resolution must cancel scheduled retry!
    const ackRes = await fetch(`${baseUrl}/api/incidents/${incidentId}/acknowledge`, {
      method: 'POST',
    });
    assert.equal(ackRes.status, 200);
    const ackBody = (await ackRes.json()) as { incident: { status: string } };
    assert.equal(ackBody.incident.status, 'ACKNOWLEDGED');

    const badResolve = await fetch(`${baseUrl}/api/incidents/${incidentId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolutionMethod: '' }),
    });
    assert.equal(badResolve.status, 400);

    const resolveRes = await fetch(`${baseUrl}/api/incidents/${incidentId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolutionMethod: 'MANUAL_API_FIX' }),
    });
    assert.equal(resolveRes.status, 200);
    const resolveBody = (await resolveRes.json()) as {
      incident: { status: string; resolutionMethod: string };
    };
    assert.equal(resolveBody.incident.status, 'RESOLVED');
    assert.equal(resolveBody.incident.resolutionMethod, 'MANUAL_API_FIX');

    // Re-acknowledging or re-resolving returns 409 CONFLICT
    assert.equal(
      (await fetch(`${baseUrl}/api/incidents/${incidentId}/acknowledge`, { method: 'POST' }))
        .status,
      409
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/incidents/${incidentId}/resolve`, { method: 'POST' })).status,
      409
    );

    // Cancelled retry state must NOT dispatch when RetryWorker runs past +30s
    const retryAfterResolve = await monitoringService.getRetryStateByOriginalExecutionId(
      failEval.execution.id
    );
    assert.equal(retryAfterResolve?.status, 'CANCELLED');
    assert.equal(retryAfterResolve?.scheduledRetryAt, null);
    const batch = await retryWorker.processDueRetries(new Date('2026-01-01T00:30:00.000Z'));
    assert.equal(batch.claimedCount, 0);

    // After resolving the active incident, 19/20 = 95% -> workflow health returns to HEALTHY while latestExecutionStatus stays FAILED
    const wfAfterResolveRes = await fetch(`${baseUrl}/api/workflows/${wf.workflowId}`);
    const wfAfterResolve = (await wfAfterResolveRes.json()) as {
      workflow: { healthStatus: string; latestExecutionStatus: string };
    };
    assert.equal(wfAfterResolve.workflow.healthStatus, 'HEALTHY');
    assert.equal(wfAfterResolve.workflow.latestExecutionStatus, 'FAILED');
    void defaults;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('OverdueEvaluationWorker detects overdue RUNNING executions, deduplicates batch/periodic alerts, prevents overlap, and stops cleanly', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const telegramAlerts: string[] = [];

  let releaseSlowTelegram!: () => void;
  let blockFirstTelegram = false;
  let telegramStarted!: () => void;
  const telegramStartedPromise = new Promise<void>((resolve) => {
    telegramStarted = resolve;
  });

  const mockFetch: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('telegram.example.test')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text: string };
      telegramAlerts.push(body.text);
      if (blockFirstTelegram) {
        blockFirstTelegram = false;
        telegramStarted();
        await new Promise<void>((done) => {
          releaseSlowTelegram = done;
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const { monitoringService, notificationService, overdueWorker } = await createBackendRuntime({
    db,
    logger,
    monitoringConfig: {
      ...loadConfig({}).monitoring,
      overduePollIntervalMs: 25,
    },
    telegramConfig: {
      botToken: TEST_BOT_TOKEN,
      defaultChatId: TEST_CHAT_ID,
      apiBaseUrl: 'https://telegram.example.test',
      timeoutMs: 500,
    },
    fetchImpl: mockFetch,
  });

  try {
    // 1. Record TWO running executions on the SAME workflow that both become overdue together
    await monitoringService.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-overdue',
      workflowName: 'Long Batch Zap',
      externalExecutionId: 'run-1',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    await monitoringService.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-overdue',
      workflowName: 'Long Batch Zap',
      externalExecutionId: 'run-2',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:00:05.000Z',
    });

    // At +300s from run-1 -> neither exceeds 300s yet
    const beforeThreshold = await overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:05:00.000Z')
    );
    assert.equal(beforeThreshold.skipped, false);
    assert.equal(beforeThreshold.evaluation?.markedDelayedCount, 0);
    assert.equal(telegramAlerts.length, 0);

    // At +310s -> BOTH run-1 and run-2 exceed 300s, producing 1 DELAY incident and ONLY 1 Telegram alert!
    const atOverdue = await overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:05:10.000Z')
    );
    assert.equal(atOverdue.evaluation?.markedDelayedCount, 2);
    assert.equal((await monitoringService.listIncidentsForWorkflow('zapier', 'wf-overdue')).length, 1);
    assert.equal(telegramAlerts.length, 1);

    // Repeated periodic evaluation finds no remaining RUNNING executions and sends 0 alerts
    const repeatTick = await overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:05:20.000Z')
    );
    assert.equal(repeatTick.evaluation?.markedDelayedCount, 0);
    assert.equal(telegramAlerts.length, 1);

    // A 3rd RUNNING execution on the same workflow becomes overdue later -> updates existing incident, suppresses duplicate alert
    await monitoringService.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-overdue',
      workflowName: 'Long Batch Zap',
      externalExecutionId: 'run-3',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:06:00.000Z',
    });
    const thirdOverdue = await overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:11:05.000Z')
    );
    assert.equal(thirdOverdue.evaluation?.markedDelayedCount, 1);
    assert.equal((await monitoringService.listIncidentsForWorkflow('zapier', 'wf-overdue')).length, 1);
    assert.equal(
      (await monitoringService.listIncidentsForWorkflow('zapier', 'wf-overdue'))[0].failureCount,
      3
    );
    assert.equal(telegramAlerts.length, 1);

    // Overlap guard & clean stop while an overdue notification is in flight
    await monitoringService.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-overlap',
      workflowName: 'Overlap Flow',
      externalExecutionId: 'run-overlap-1',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:12:00.000Z',
    });

    blockFirstTelegram = true;
    const inFlightRun = overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:17:05.000Z')
    );
    await telegramStartedPromise;

    const overlappingRun = await overdueWorker.processOverdueExecutions(
      new Date('2026-01-01T00:17:06.000Z')
    );
    assert.equal(overlappingRun.skipped, true);

    overdueWorker.start();
    assert.equal(overdueWorker.isRunning(), true);

    let stopResolved = false;
    const stopPromise = overdueWorker.stop().then(() => {
      stopResolved = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(stopResolved, false);

    releaseSlowTelegram();
    await inFlightRun;
    await stopPromise;
    assert.equal(stopResolved, true);
    assert.equal(overdueWorker.isRunning(), false);

    // Periodic timer failure handling does not throw unhandled errors when DB check fails
    const failingWorker = new OverdueEvaluationWorker({
      monitoringService: {
        evaluateOverdueRunningExecutions: () => {
          throw new Error('Simulated DB error');
        },
      } as unknown as typeof monitoringService,
      notificationService,
      pollIntervalMs: 15,
      logger,
    });
    failingWorker.start();
    await new Promise((r) => setTimeout(r, 40));
    await failingWorker.stop();
  } finally {
    db.close();
  }
});
