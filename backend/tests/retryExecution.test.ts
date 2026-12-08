import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBackendRuntime } from '../src/app.js';
import { loadConfig, type RetryConfig } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrations.js';
import { AiSummaryService, type FetchLike } from '../src/services/aiSummaryService.js';
import { IncidentNotificationService } from '../src/services/incidentNotificationService.js';
import { MonitoringService } from '../src/services/monitoringService.js';
import { isRetryableErrorCategory } from '../src/services/retryPolicy.js';
import { RetryWorker } from '../src/services/retryWorker.js';
import { TelegramService } from '../src/services/telegramService.js';
import type { Logger } from '../src/utils/logger.js';
import { assertSafeResolvedCallbackHost, validateSafeCallbackUrl } from '../src/utils/urlSecurity.js';

const TEST_CALLBACK_URL_N8N = 'https://callbacks.example.test/n8n/retry';
const TEST_CALLBACK_URL_ZAPIER = 'https://callbacks.example.test/zapier/retry';
const TEST_CALLBACK_SECRET = 'syn-retry-callback-secret';
const TEST_N8N_SECRET = 'syn-n8n-webhook-secret';
const TEST_BOT_TOKEN = '12345:SYN_BOT_TOKEN';
const TEST_CHAT_ID = '555666777';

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

function makeRetryConfig(overrides: Partial<RetryConfig> = {}): RetryConfig {
  return {
    maxAttempts: 2,
    firstDelayMs: 30_000,
    secondDelayMs: 60_000,
    pollIntervalMs: 50,
    callbackTimeoutMs: 200,
    claimLeaseMs: 30_000,
    callbackUrls: {
      n8n: TEST_CALLBACK_URL_N8N,
      zapier: TEST_CALLBACK_URL_ZAPIER,
    },
    workflowCallbacks: {},
    callbackSecret: TEST_CALLBACK_SECRET,
    allowLocalhostCallbacks: false,
    ...overrides,
  };
}

test('classifies retryable vs non-retryable categories and blocks unsafe SSRF callback URLs', async () => {
  assert.equal(isRetryableErrorCategory('http_503'), true);
  assert.equal(isRetryableErrorCategory('http_429'), true);
  assert.equal(isRetryableErrorCategory('timeout'), true);
  assert.equal(isRetryableErrorCategory('network_error'), true);
  assert.equal(isRetryableErrorCategory('http_401'), false);
  assert.equal(isRetryableErrorCategory('http_403'), false);
  assert.equal(isRetryableErrorCategory('validation_error'), false);
  assert.equal(isRetryableErrorCategory('general_failure'), false);

  assert.throws(() => validateSafeCallbackUrl('http://callbacks.example.test/retry'), /HTTPS/);
  assert.throws(() => validateSafeCallbackUrl('https://user:pass@callbacks.example.test/retry'), /credentials/);
  assert.throws(() => validateSafeCallbackUrl('https://169.254.169.254/latest/meta-data'), /private or reserved/);
  assert.throws(() => validateSafeCallbackUrl('https://10.0.0.5/internal'), /private or reserved/);
  assert.throws(() => validateSafeCallbackUrl('https://127.0.0.1/local'), /private or reserved/);
  assert.throws(() => validateSafeCallbackUrl('https://metadata.google.internal/computeMetadata'), /not allowed/);

  assert.equal(
    validateSafeCallbackUrl('https://callbacks.example.test/n8n/retry'),
    'https://callbacks.example.test/n8n/retry'
  );

  // DNS resolving to private IP is also blocked
  await assert.rejects(
    () =>
      assertSafeResolvedCallbackHost(
        'https://rebind.example.test/retry',
        {},
        async () => [{ address: '192.168.1.10', family: 4 }]
      ),
    /blocked private or reserved IP/
  );
});

test('schedules exact 30s and 60s retries, enforces max 2 attempts, and never resolves incident from retries alone', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger, entries } = createCapturingLogger();
  const defaults = loadConfig({});
  const retryConfig = makeRetryConfig();
  const monitoring = new MonitoringService(db, defaults.monitoring, logger, retryConfig);

  const callbackRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sentTelegramAlerts: string[] = [];

  const mockFetch: FetchLike = async (input, init) => {
    const url = String(input);
    if (url.includes('callbacks.example.test')) {
      callbackRequests.push({
        url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    }
    if (url.includes('telegram.example.test')) {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { text: string };
      sentTelegramAlerts.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const ai = new AiSummaryService(defaults.ai, logger, mockFetch);
  const tg = new TelegramService(
    {
      botToken: TEST_BOT_TOKEN,
      defaultChatId: TEST_CHAT_ID,
      apiBaseUrl: 'https://telegram.example.test',
      timeoutMs: 200,
    },
    logger,
    mockFetch
  );
  const notifications = new IncidentNotificationService(db, ai, tg, logger);
  const worker = new RetryWorker({
    db,
    retryConfig,
    logger,
    notificationService: notifications,
    fetchImpl: mockFetch,
  });

  try {
    // Non-retryable failure -> NON_RETRYABLE, never scheduled
    const nonRetryable = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-auth-fail',
        workflowName: 'Auth Fail Flow',
        externalExecutionId: 'exec-401',
        status: 'FAILED',
        startedAt: '2026-01-01T00:00:00.000Z',
        errorMessage: 'HTTP 401 unauthorized',
      },
      new Date('2026-01-01T00:00:00.000Z')
    );
    assert.equal(nonRetryable.retryState?.status, 'NON_RETRYABLE');
    assert.equal(nonRetryable.retryState?.isRetryable, false);
    assert.equal(nonRetryable.retryState?.scheduledRetryAt, null);

    // Retryable failure -> SCHEDULED at t0 + 30s
    const t0 = new Date('2026-01-01T01:00:00.000Z');
    const origFail = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-retry',
        workflowName: 'Retry Flow',
        externalExecutionId: 'exec-orig',
        status: 'FAILED',
        startedAt: '2026-01-01T01:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      t0
    );
    await notifications.handleExecutionResult(origFail, t0);
    assert.equal(origFail.retryState?.status, 'SCHEDULED');
    assert.equal(origFail.retryState?.attemptCount, 0);
    assert.equal(origFail.retryState?.scheduledRetryAt, '2026-01-01T01:00:30.000Z');

    // Before 30s -> not due yet
    const earlyBatch = await worker.processDueRetries(new Date('2026-01-01T01:00:29.999Z'));
    assert.equal(earlyBatch.claimedCount, 0);

    // At exactly +30s -> dispatches retry #1
    const firstBatch = await worker.processDueRetries(new Date('2026-01-01T01:00:30.000Z'));
    assert.equal(firstBatch.claimedCount, 1);
    assert.equal(firstBatch.dispatchedCount, 1);
    assert.equal(callbackRequests.length, 1);
    assert.equal(callbackRequests[0].body.originalExecutionId, 'exec-orig');
    assert.equal(callbackRequests[0].body.workflowId, 'wf-retry');
    assert.equal(callbackRequests[0].body.retryAttemptNumber, 1);

    // Retry attempt alone must NOT resolve the incident
    const incAfterDispatch1 = await monitoring.getIncidentById(origFail.failureIncident!.id);
    assert.equal(incAfterDispatch1?.status, 'OPEN');

    // First retry execution fails -> schedules second and final retry at +60s
    const t1Fail = new Date('2026-01-01T01:00:35.000Z');
    const retry1Fail = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-retry',
        workflowName: 'Retry Flow',
        externalExecutionId: 'exec-retry-1',
        status: 'FAILED',
        startedAt: '2026-01-01T01:00:31.000Z',
        errorMessage: 'HTTP 503 service unavailable',
        originalExecutionId: 'exec-orig',
        retryAttemptNumber: 1,
      },
      t1Fail
    );
    await notifications.handleExecutionResult(retry1Fail, t1Fail);
    assert.equal(retry1Fail.retryState?.id, origFail.retryState?.id);
    assert.equal(retry1Fail.retryState?.attemptCount, 1);
    assert.equal(retry1Fail.retryState?.status, 'SCHEDULED');
    assert.equal(retry1Fail.retryState?.scheduledRetryAt, '2026-01-01T01:01:35.000Z');

    // At +59s after retry 1 fail -> not due yet
    const before60s = await worker.processDueRetries(new Date('2026-01-01T01:01:34.000Z'));
    assert.equal(before60s.claimedCount, 0);

    // At +60s -> dispatches retry #2
    const secondBatch = await worker.processDueRetries(new Date('2026-01-01T01:01:35.000Z'));
    assert.equal(secondBatch.dispatchedCount, 1);
    assert.equal(callbackRequests.length, 2);
    assert.equal(callbackRequests[1].body.retryAttemptNumber, 2);

    // Second retry execution fails -> EXHAUSTED, stops retrying, preserves incident & alerts
    const t2Fail = new Date('2026-01-01T01:01:40.000Z');
    const retry2Fail = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-retry',
        workflowName: 'Retry Flow',
        externalExecutionId: 'exec-retry-2',
        status: 'FAILED',
        startedAt: '2026-01-01T01:01:36.000Z',
        errorMessage: 'HTTP 503 service unavailable',
        originalExecutionId: 'exec-orig',
        retryAttemptNumber: 2,
      },
      t2Fail
    );
    await notifications.handleExecutionResult(retry2Fail, t2Fail);
    assert.equal(retry2Fail.retryState?.status, 'EXHAUSTED');
    assert.equal(retry2Fail.retryState?.attemptCount, 2);
    assert.equal(retry2Fail.retryState?.scheduledRetryAt, null);
    assert.equal(retry2Fail.retryExhausted, true);
    assert.equal(sentTelegramAlerts.length, 1);

    // Further ticks dispatch nothing
    const afterExhausted = await worker.processDueRetries(new Date('2026-01-01T02:00:00.000Z'));
    assert.equal(afterExhausted.claimedCount, 0);

    // Unrelated error category on same workflow stays open while matching category recovers on SUCCESS
    const unrelatedFail = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-retry',
        workflowName: 'Retry Flow',
        externalExecutionId: 'exec-unrelated',
        status: 'FAILED',
        startedAt: '2026-01-01T01:02:00.000Z',
        errorMessage: 'HTTP 403 forbidden',
      },
      new Date('2026-01-01T01:02:00.000Z')
    );

    const recover = await monitoring.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-retry',
        workflowName: 'Retry Flow',
        externalExecutionId: 'exec-recover',
        status: 'SUCCESS',
        startedAt: '2026-01-01T01:03:00.000Z',
        durationMs: 500,
        originalExecutionId: 'exec-orig',
      },
      new Date('2026-01-01T01:03:00.000Z')
    );
    assert.deepEqual(
      recover.resolvedIncidents.map((i) => i.id),
      [origFail.failureIncident!.id]
    );
    assert.equal(
      (await monitoring.getIncidentById(unrelatedFail.failureIncident!.id))?.status,
      'OPEN'
    );
    assert.equal(recover.retryState?.status, 'SUCCEEDED');

    const logsText = JSON.stringify(entries);
    assert.equal(logsText.includes(TEST_CALLBACK_SECRET), false);
    assert.equal(logsText.includes(TEST_BOT_TOKEN), false);
  } finally {
    db.close();
  }
});

test('handles missing callback configuration and callback HTTP failures/timeouts safely', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const defaults = loadConfig({});

  try {
    // 1. Missing callback -> recorded as NO_CALLBACK without dispatching
    const noCallbackCfg = makeRetryConfig({
      callbackUrls: { n8n: null, zapier: null },
    });
    const monNoCb = new MonitoringService(db, defaults.monitoring, logger, noCallbackCfg);
    const noCbRes = await monNoCb.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-nocb',
      workflowName: 'No Callback Zap',
      externalExecutionId: 'exec-nocb',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      errorMessage: 'Connection timed out',
    });
    assert.equal(noCbRes.retryState?.status, 'NO_CALLBACK');
    assert.equal(noCbRes.retryState?.scheduledRetryAt, null);

    // 2. Callback HTTP 500 then timeout -> preserves retry state and exhausts cleanly on attempt 2
    const retryCfg = makeRetryConfig();
    const monWithCb = new MonitoringService(db, defaults.monitoring, logger, retryCfg);
    const t0 = new Date('2026-01-01T00:10:00.000Z');
    const failRes = await monWithCb.recordAndEvaluateExecution(
      {
        sourcePlatform: 'zapier',
        externalWorkflowId: 'wf-cbfail',
        workflowName: 'Callback Fail Zap',
        externalExecutionId: 'exec-cbfail',
        status: 'FAILED',
        startedAt: '2026-01-01T00:10:00.000Z',
        errorMessage: 'HTTP 429 rate limit',
      },
      t0
    );

    let callIndex = 0;
    const failingFetch: FetchLike = async () => {
      callIndex++;
      if (callIndex === 1) {
        return new Response('server error', { status: 500 });
      }
      const err = new Error('Timed out');
      err.name = 'TimeoutError';
      throw err;
    };

    const worker = new RetryWorker({
      db,
      retryConfig: retryCfg,
      logger,
      fetchImpl: failingFetch,
    });

    const b1 = await worker.processDueRetries(new Date('2026-01-01T00:10:30.000Z'));
    assert.equal(b1.failedCount, 1);
    const afterAttempt1 = (await monWithCb.getRetryStateByOriginalExecutionId(failRes.execution.id))!;
    assert.equal(afterAttempt1.status, 'SCHEDULED');
    assert.equal(afterAttempt1.attemptCount, 1);
    assert.equal(afterAttempt1.scheduledRetryAt, '2026-01-01T00:11:30.000Z');

    const b2 = await worker.processDueRetries(new Date('2026-01-01T00:11:30.000Z'));
    assert.equal(b2.failedCount, 1);
    const afterAttempt2 = (await monWithCb.getRetryStateByOriginalExecutionId(failRes.execution.id))!;
    assert.equal(afterAttempt2.status, 'EXHAUSTED');
    assert.equal(afterAttempt2.attemptCount, 2);

    const attempts = await monWithCb.listRetryAttempts(afterAttempt2.id);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].status, 'FAILED');
    assert.equal(attempts[0].callbackStatusCode, 500);
    assert.equal(attempts[1].status, 'FAILED');
    assert.match(attempts[1].sanitizedErrorMessage ?? '', /TimeoutError/);
  } finally {
    db.close();
  }
});

test('protects against concurrent dispatch and persists retry schedule across DB restart', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-p6-restart-'));
  const dbPath = path.join(tempDir, 'monitor.db');
  const retryCfg = makeRetryConfig();
  const defaults = loadConfig({});
  const { logger } = createCapturingLogger();

  try {
    // Session 1: ingest retryable failure, then close DB before retry is due
    const db1 = await openTestDatabase(dbPath);
    await runMigrations(db1);
    const mon1 = new MonitoringService(db1, defaults.monitoring, logger, retryCfg);
    const t0 = new Date('2026-01-01T02:00:00.000Z');
    const created = await mon1.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-restart',
        workflowName: 'Restart Flow',
        externalExecutionId: 'exec-r0',
        status: 'FAILED',
        startedAt: '2026-01-01T02:00:00.000Z',
        errorMessage: 'ECONNRESET network error',
      },
      t0
    );
    db1.close();

    // Session 2: reopen DB and run two concurrent worker instances at due time
    const db2 = await openTestDatabase(dbPath);
    await runMigrations(db2);
    let dispatchCalls = 0;
    const slowCallbackFetch: FetchLike = async () => {
      dispatchCalls++;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const workerA = new RetryWorker({
      db: db2,
      retryConfig: retryCfg,
      logger,
      fetchImpl: slowCallbackFetch,
    });
    const workerB = new RetryWorker({
      db: db2,
      retryConfig: retryCfg,
      logger,
      fetchImpl: slowCallbackFetch,
    });

    const dueTime = new Date('2026-01-01T02:00:30.000Z');
    const [resA, resB] = await Promise.all([
      workerA.processDueRetries(dueTime),
      workerB.processDueRetries(dueTime),
    ]);

    assert.equal(resA.claimedCount + resB.claimedCount, 1);
    assert.equal(dispatchCalls, 1);

    const mon2 = new MonitoringService(db2, defaults.monitoring, logger, retryCfg);
    const state = (await mon2.getRetryStateByOriginalExecutionId(created.execution.id))!;
    assert.equal(state.attemptCount, 1);
    assert.equal(state.status, 'DISPATCHED');
    assert.equal((await mon2.listRetryAttempts(state.id)).length, 1);

    db2.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('webhook ingestion stays responsive while slow callback runs in RetryWorker', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const retryCfg = makeRetryConfig({ callbackTimeoutMs: 1000 });

  let releaseSlowCallback!: () => void;
  let callbackEntered!: () => void;
  const callbackEnteredPromise = new Promise<void>((resolve) => {
    callbackEntered = resolve;
  });

  const mockFetch: FetchLike = async (input) => {
    const url = String(input);
    if (url.includes('callbacks.example.test')) {
      callbackEntered();
      await new Promise<void>((done) => {
        releaseSlowCallback = done;
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const { app, retryWorker } = await createBackendRuntime({
    db,
    logger,
    n8nWebhookSecret: TEST_N8N_SECRET,
    retryConfig: retryCfg,
    fetchImpl: mockFetch,
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Unexpected address');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Seed a due retry in the past
    const seedRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_N8N_SECRET,
      },
      body: JSON.stringify({
        workflowId: 'wf-resp',
        workflowName: 'Responsive Flow',
        executionId: 'exec-resp-1',
        status: 'error',
        startedAt: '2026-01-01T00:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      }),
    });
    assert.equal(seedRes.status, 201);

    // 2. Trigger worker with future time so callback starts and blocks
    const futureWorkerPromise = retryWorker.processDueRetries(
      new Date(Date.now() + 60_000)
    );
    await callbackEnteredPromise;

    // 3. While callback is blocked, webhook ingestion responds immediately
    const ingestWhileBlocked = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_N8N_SECRET,
      },
      body: JSON.stringify({
        workflowId: 'wf-resp-2',
        workflowName: 'Second Flow',
        executionId: 'exec-resp-2',
        status: 'success',
        startedAt: '2026-01-01T00:01:00.000Z',
        durationMs: 500,
      }),
    });
    assert.equal(ingestWhileBlocked.status, 201);

    // 4. Test worker start/stop cleanly drains in-flight work
    retryWorker.start();
    assert.equal(retryWorker.isRunning(), true);
    releaseSlowCallback();
    await futureWorkerPromise;
    await retryWorker.stop();
    assert.equal(retryWorker.isRunning(), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('reclaims expired crash-stranded claims without incrementing attempt_count while respecting unexpired leases', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-p6-crash-'));
  const dbPath = path.join(tempDir, 'monitor.db');
  const retryCfg = makeRetryConfig({ claimLeaseMs: 30_000 });
  const defaults = loadConfig({});
  const { logger } = createCapturingLogger();

  try {
    // 1. Seed a failure and simulate process crash right after DB claim (status=DISPATCHED, attempt=PENDING)
    const db1 = await openTestDatabase(dbPath);
    await runMigrations(db1);
    const mon1 = new MonitoringService(db1, defaults.monitoring, logger, retryCfg);
    const t0 = new Date('2026-01-01T03:00:00.000Z');
    const created = await mon1.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-crash',
        workflowName: 'Crash Flow',
        externalExecutionId: 'exec-c0',
        status: 'FAILED',
        startedAt: '2026-01-01T03:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      t0
    );

    const claimTime = new Date('2026-01-01T03:00:30.000Z');
    const leaseExpires = new Date(claimTime.getTime() + 30_000).toISOString();
    const expectedIdemKey = 'wrm-retry:n8n:wf-crash:exec-c0:attempt-1';
    (await db1.run(`UPDATE retry_states
         SET status = 'DISPATCHED',
             attempt_count = 1,
             last_attempt_at = ?,
             scheduled_retry_at = NULL,
             claim_expires_at = ?,
             updated_at = ?
         WHERE id = ?`, [claimTime.toISOString(), leaseExpires, claimTime.toISOString(), created.retryState!.id]));
    (await db1.run(`INSERT INTO retry_attempts (
          retry_state_id, attempt_number, status, idempotency_key, dispatched_at, created_at
        ) VALUES (?, 1, 'PENDING', ?, ?, ?)`, [created.retryState!.id, expectedIdemKey, claimTime.toISOString(), claimTime.toISOString()]));
    db1.close();

    // 2. Restart DB and check unexpired vs expired lease handling
    const db2 = await openTestDatabase(dbPath);
    await runMigrations(db2);
    const receivedHeaders: Array<Record<string, unknown>> = [];
    const mockFetch: FetchLike = async (_url, init) => {
      receivedHeaders.push((init?.headers ?? {}) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    };

    const worker = new RetryWorker({
      db: db2,
      retryConfig: retryCfg,
      logger,
      fetchImpl: mockFetch,
    });

    // Unexpired lease (1ms before expiry) must NOT reclaim or dispatch
    const unexpired = await worker.processDueRetries(new Date(Date.parse(leaseExpires) - 1));
    assert.equal(unexpired.claimedCount, 0);
    assert.equal(unexpired.reclaimedCount, 0);
    assert.equal(receivedHeaders.length, 0);

    // Expired lease -> reclaims the exact same attempt without bumping attempt_count or inserting duplicate row
    const expired = await worker.processDueRetries(new Date(Date.parse(leaseExpires)));
    assert.equal(expired.claimedCount, 1);
    assert.equal(expired.reclaimedCount, 1);
    assert.equal(expired.dispatchedCount, 1);
    assert.equal(receivedHeaders.length, 1);
    assert.equal(receivedHeaders[0]['Idempotency-Key'], expectedIdemKey);

    const mon2 = new MonitoringService(db2, defaults.monitoring, logger, retryCfg);
    const stateAfter = (await mon2.getRetryStateByOriginalExecutionId(created.execution.id))!;
    assert.equal(stateAfter.attemptCount, 1);
    assert.equal(stateAfter.claimExpiresAt, null);
    assert.equal(stateAfter.status, 'DISPATCHED');

    const attempts = await mon2.listRetryAttempts(stateAfter.id);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].status, 'DISPATCHED');
    assert.equal(attempts[0].idempotencyKey, expectedIdemKey);

    // Subsequent tick must NOT re-dispatch already completed attempt
    const afterDone = await worker.processDueRetries(new Date(Date.parse(leaseExpires) + 60_000));
    assert.equal(afterDone.claimedCount, 0);
    assert.equal(receivedHeaders.length, 1);

    db2.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('sends deterministic Idempotency-Key when recovering after crash between remote acceptance and local persistence', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const defaults = loadConfig({});
  const retryCfg = makeRetryConfig({ claimLeaseMs: 10_000 });
  const mon = new MonitoringService(db, defaults.monitoring, logger, retryCfg);

  const seenIdempotencyKeys: string[] = [];
  let simulatePostAcceptCrash = true;

  const crashyFetch: FetchLike = async (_url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenIdempotencyKeys.push(headers['Idempotency-Key']);
    if (simulatePostAcceptCrash) {
      // Simulate process failing locally after remote accepted request before response persistence
      throw new Error('Simulated local crash after remote acceptance');
    }
    return new Response(JSON.stringify({ accepted: true }), { status: 202 });
  };

  try {
    const t0 = new Date('2026-01-01T04:00:00.000Z');
    const created = await mon.recordAndEvaluateExecution(
      {
        sourcePlatform: 'zapier',
        externalWorkflowId: 'wf-idem',
        workflowName: 'Idem Zap',
        externalExecutionId: 'exec-idem-0',
        status: 'FAILED',
        startedAt: '2026-01-01T04:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      t0
    );

    // Use a worker where attempt 1 crashes after remote accepts: reset DB state to simulate unpersisted response
    const worker1 = new RetryWorker({
      db,
      retryConfig: retryCfg,
      logger,
      fetchImpl: crashyFetch,
    });
    await worker1.processDueRetries(new Date('2026-01-01T04:00:30.000Z'));

    // Put DB back into the exact pre-response crash state (DISPATCHED + expired lease + PENDING attempt)
    (await db.run(`UPDATE retry_states
       SET status = 'DISPATCHED',
           attempt_count = 1,
           scheduled_retry_at = NULL,
           claim_expires_at = '2026-01-01T04:00:40.000Z'
       WHERE id = ?`, [created.retryState!.id]));
    (await db.run(`UPDATE retry_attempts
       SET status = 'PENDING',
           callback_status_code = NULL,
           sanitized_error_message = NULL,
           completed_at = NULL
       WHERE retry_state_id = ? AND attempt_number = 1`, [created.retryState!.id]));

    simulatePostAcceptCrash = false;
    const worker2 = new RetryWorker({
      db,
      retryConfig: retryCfg,
      logger,
      fetchImpl: crashyFetch,
    });
    const recovered = await worker2.processDueRetries(new Date('2026-01-01T04:00:41.000Z'));
    assert.equal(recovered.reclaimedCount, 1);
    assert.equal(recovered.dispatchedCount, 1);
    assert.equal(seenIdempotencyKeys.length, 2);
    assert.equal(seenIdempotencyKeys[0], seenIdempotencyKeys[1]);
    assert.equal(seenIdempotencyKeys[0], 'wrm-retry:zapier:wf-idem:exec-idem-0:attempt-1');
  } finally {
    db.close();
  }
});

test('real socket transport pins single DNS lookup, blocks DNS rebinding before connect, and rejects redirects', async () => {
  const targetHits: string[] = [];
  const redirectTargetHits: string[] = [];

  const targetServer = http.createServer((req, res) => {
    targetHits.push(String(req.headers['idempotency-key'] ?? ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  const redirectTargetServer = http.createServer((_req, res) => {
    redirectTargetHits.push('hit');
    res.writeHead(200);
    res.end('should never be reached');
  });

  await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', () => resolve()));
  await new Promise<void>((resolve) => redirectTargetServer.listen(0, '127.0.0.1', () => resolve()));

  const targetAddr = targetServer.address() as { port: number };
  const redirectTargetAddr = redirectTargetServer.address() as { port: number };

  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(302, {
      Location: `http://127.0.0.1:${redirectTargetAddr.port}/internal`,
    });
    res.end();
  });
  await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', () => resolve()));
  const redirectAddr = redirectServer.address() as { port: number };

  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const defaults = loadConfig({});

  try {
    // 1. Pinned DNS lookup on actual socket connection: localhost -> 127.0.0.1 succeeds with 1 lookup
    let dnsCalls = 0;
    const pinnedCfg = makeRetryConfig({
      allowLocalhostCallbacks: true,
      callbackUrls: {
        n8n: `http://localhost:${targetAddr.port}/retry`,
        zapier: null,
      },
    });
    const monPinned = new MonitoringService(db, defaults.monitoring, logger, pinnedCfg);
    const t0 = new Date('2026-01-01T05:00:00.000Z');
    await monPinned.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-pinned',
        workflowName: 'Pinned Flow',
        externalExecutionId: 'exec-pin-1',
        status: 'FAILED',
        startedAt: '2026-01-01T05:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      t0
    );

    const pinnedWorker = new RetryWorker({
      db,
      retryConfig: pinnedCfg,
      logger,
      dnsLookup: async () => {
        dnsCalls++;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const pinnedOut = await pinnedWorker.processDueRetries(new Date('2026-01-01T05:00:30.000Z'));
    assert.equal(pinnedOut.dispatchedCount, 1);
    assert.equal(dnsCalls, 1);
    assert.deepEqual(targetHits, ['wrm-retry:n8n:wf-pinned:exec-pin-1:attempt-1']);

    // 2. DNS rebinding to private/loopback IP when allowLocalhostCallbacks=false is blocked before TCP connect
    const rebindHitsBefore = targetHits.length;
    const rebindCfg = makeRetryConfig({
      allowLocalhostCallbacks: false,
      callbackUrls: {
        n8n: `https://rebind.example.test:${targetAddr.port}/retry`,
        zapier: null,
      },
    });
    const monRebind = new MonitoringService(db, defaults.monitoring, logger, rebindCfg);
    const rebindCreated = await monRebind.recordAndEvaluateExecution(
      {
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-rebind',
        workflowName: 'Rebind Flow',
        externalExecutionId: 'exec-rebind-1',
        status: 'FAILED',
        startedAt: '2026-01-01T05:05:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      new Date('2026-01-01T05:05:00.000Z')
    );

    const rebindWorker = new RetryWorker({
      db,
      retryConfig: rebindCfg,
      logger,
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    const rebindOut = await rebindWorker.processDueRetries(new Date('2026-01-01T05:05:30.000Z'));
    assert.equal(rebindOut.failedCount, 1);
    assert.equal(targetHits.length, rebindHitsBefore);
    const rebindState = (await monRebind.getRetryStateByOriginalExecutionId(rebindCreated.execution.id))!;
    const rebindAttempt = (await monRebind.listRetryAttempts(rebindState.id))[0];
    assert.equal(rebindAttempt.status, 'FAILED');
    assert.match(rebindAttempt.sanitizedErrorMessage ?? '', /blocked private or reserved IP/);

    // 3. HTTP 302 redirect to another destination is rejected and never followed
    const redirectCfg = makeRetryConfig({
      allowLocalhostCallbacks: true,
      callbackUrls: {
        n8n: null,
        zapier: `http://127.0.0.1:${redirectAddr.port}/redirect`,
      },
    });
    const monRedirect = new MonitoringService(db, defaults.monitoring, logger, redirectCfg);
    const redirCreated = await monRedirect.recordAndEvaluateExecution(
      {
        sourcePlatform: 'zapier',
        externalWorkflowId: 'wf-redir',
        workflowName: 'Redirect Flow',
        externalExecutionId: 'exec-redir-1',
        status: 'FAILED',
        startedAt: '2026-01-01T05:10:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      },
      new Date('2026-01-01T05:10:00.000Z')
    );

    const redirectWorker = new RetryWorker({
      db,
      retryConfig: redirectCfg,
      logger,
    });
    const redirOut = await redirectWorker.processDueRetries(new Date('2026-01-01T05:10:30.000Z'));
    assert.equal(redirOut.failedCount, 1);
    assert.equal(redirectTargetHits.length, 0);
    const redirState = (await monRedirect.getRetryStateByOriginalExecutionId(redirCreated.execution.id))!;
    const redirAttempt = (await monRedirect.listRetryAttempts(redirState.id))[0];
    assert.equal(redirAttempt.status, 'FAILED');
    assert.match(redirAttempt.sanitizedErrorMessage ?? '', /disallowed redirect \(HTTP 302\)/);
  } finally {
    await new Promise<void>((resolve) => targetServer.close(() => resolve()));
    await new Promise<void>((resolve) => redirectTargetServer.close(() => resolve()));
    await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    db.close();
  }
});
