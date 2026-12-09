import type { Db } from '../src/db/db.js';
import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrations.js';
import { mapN8nPayloadToExecutionInput } from '../src/integrations/n8nAdapter.js';
import type { Logger } from '../src/utils/logger.js';

const TEST_SECRET = 'synthetic-n8n-webhook-secret';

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

async function startN8nTestServer(webhookSecret: string | null = TEST_SECRET): Promise<{
  db: Db;
  server: http.Server;
  baseUrl: string;
  logEntries: Array<{ level: string; message: string; meta?: Record<string, unknown> }>;
}> {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger, entries } = createCapturingLogger();
  const app = await createApp({
    db,
    logger,
    n8nWebhookSecret: webhookSecret,
  });

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Unexpected server address');
      }
      resolve({
        db,
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        logEntries: entries,
      });
    });
  });
}

test('mapN8nPayloadToExecutionInput maps nested and flat n8n payloads and rejects invalid ones', () => {
  const nested = mapN8nPayloadToExecutionInput({
    workflow: { id: 42, name: 'Daily Sync' },
    execution: {
      id: 900,
      status: 'error',
      startedAt: '2026-01-01T00:00:00.000Z',
      stoppedAt: '2026-01-01T00:00:04.000Z',
      error: { message: 'HTTP 503 service unavailable', name: 'NodeApiError' },
    },
  });
  assert.equal(nested.sourcePlatform, 'n8n');
  assert.equal(nested.externalWorkflowId, '42');
  assert.equal(nested.externalExecutionId, '900');
  assert.equal(nested.status, 'FAILED');
  assert.equal(nested.completedAt, '2026-01-01T00:00:04.000Z');
  assert.equal(nested.errorMessage, 'HTTP 503 service unavailable');

  const flat = mapN8nPayloadToExecutionInput({
    workflowId: 'wf-flat',
    workflowName: 'Flat Flow',
    executionId: 'exec-flat',
    status: 'success',
    startedAt: '2026-01-01T00:00:00.000Z',
    durationSeconds: 305,
  });
  assert.equal(flat.status, 'SUCCESS');
  assert.equal(flat.durationMs, 305_000);

  assert.throws(() => mapN8nPayloadToExecutionInput(['invalid']), /JSON object/);
  assert.throws(
    () =>
      mapN8nPayloadToExecutionInput({
        platform: 'zapier',
        workflowId: '1',
        workflowName: 'Wrong',
        executionId: '2',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
      }),
    /must be "n8n"/
  );
  assert.throws(
    () =>
      mapN8nPayloadToExecutionInput({
        workflowId: '1',
        workflowName: 'Bad Status',
        executionId: '2',
        status: 'canceled',
        startedAt: '2026-01-01T00:00:00.000Z',
      }),
    /Unsupported n8n execution status/
  );
});

test('POST /webhooks/n8n enforces webhook authentication and fails closed when unconfigured', async () => {
  const unconfigured = await startN8nTestServer(null);
  try {
    const res = await fetch(`${unconfigured.baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
  } finally {
    await new Promise<void>((resolve) => unconfigured.server.close(() => resolve()));
    unconfigured.db.close();
  }

  const configured = await startN8nTestServer(TEST_SECRET);
  try {
    const missingAuth = await fetch(`${configured.baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missingAuth.status, 401);

    const wrongAuth = await fetch(`${configured.baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'wrong-secret',
      },
      body: JSON.stringify({}),
    });
    assert.equal(wrongAuth.status, 401);

    // Bearer header auth is also accepted
    const bearerOk = await fetch(`${configured.baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_SECRET}`,
      },
      body: JSON.stringify({
        workflowId: 'wf-auth',
        workflowName: 'Bearer Flow',
        executionId: 'exec-auth-1',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 1200,
      }),
    });
    assert.equal(bearerOk.status, 201);

    const serializedLogs = JSON.stringify(configured.logEntries);
    assert.equal(serializedLogs.includes(TEST_SECRET), false);
    assert.equal(serializedLogs.includes('wrong-secret'), false);
  } finally {
    await new Promise<void>((resolve) => configured.server.close(() => resolve()));
    configured.db.close();
  }
});

test('POST /webhooks/n8n handles valid payloads, malformed inputs, duplicates, conflicts, and redaction', async () => {
  const { db, server, baseUrl, logEntries } = await startN8nTestServer(TEST_SECRET);

  try {
    // 1. Malformed JSON -> 400
    const badJson = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: '{bad-json',
    });
    assert.equal(badJson.status, 400);

    // 2. Missing required fields -> 400
    const missingFields = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify({
        workflow: { id: 'wf-1' },
      }),
    });
    assert.equal(missingFields.status, 400);
    const missingBody = (await missingFields.json()) as { error: { code: string } };
    assert.equal(missingBody.error.code, 'BAD_REQUEST');

    // 3. Valid failure payload containing synthetic secret & PII -> 201, sanitized in DB, absent from logs
    const failurePayload = {
      workflow: { id: 'wf-n8n-1', name: 'Attendance Sync' },
      execution: {
        id: 'n8n-exec-1',
        status: 'error',
        startedAt: '2026-01-01T00:00:00.000Z',
        stoppedAt: '2026-01-01T00:00:03.000Z',
        error: {
          message:
            'HTTP 503 upstream failure api_key=syn_secret_98765 Authorization: Bearer tok_synth_12345 for alice@example.com +1-555-321-9876',
        },
      },
    };

    const failRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify(failurePayload),
    });
    assert.equal(failRes.status, 201);
    const failBody = (await failRes.json()) as {
      accepted: boolean;
      duplicate: boolean;
      status: string;
      failureIncidentId: number;
      failureIncidentSeverity: string;
    };
    assert.equal(failBody.accepted, true);
    assert.equal(failBody.duplicate, false);
    assert.equal(failBody.status, 'FAILED');
    assert.equal(failBody.failureIncidentSeverity, 'DEGRADED');

    // Verify stored execution & incident have no raw secret or PII
    const execRow = (await db.get('SELECT sanitized_error_message, error_category FROM executions WHERE external_execution_id = ?', ['n8n-exec-1'])) as { sanitized_error_message: string; error_category: string };
    assert.equal(execRow.error_category, 'http_503');
    assert.equal(execRow.sanitized_error_message.includes('syn_secret_98765'), false);
    assert.equal(execRow.sanitized_error_message.includes('tok_synth_12345'), false);
    assert.equal(execRow.sanitized_error_message.includes('alice@example.com'), false);
    assert.equal(execRow.sanitized_error_message.includes('555-321-9876'), false);
    assert.match(execRow.sanitized_error_message, /HTTP 503/);
    assert.match(execRow.sanitized_error_message, /\[REDACTED\]/);

    const incRow = (await db.get('SELECT failure_count, sanitized_diagnostic_error FROM incidents WHERE id = ?', [failBody.failureIncidentId])) as { failure_count: number; sanitized_diagnostic_error: string };
    assert.equal(incRow.failure_count, 1);
    assert.equal(incRow.sanitized_diagnostic_error.includes('syn_secret_98765'), false);

    // 4. Exact duplicate event -> 200 duplicate: true, failure_count stays 1
    const dupRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify(failurePayload),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = (await dupRes.json()) as { duplicate: boolean };
    assert.equal(dupBody.duplicate, true);

    const incAfterDup = (await db.get('SELECT failure_count FROM incidents WHERE id = ?', [failBody.failureIncidentId])) as { failure_count: number };
    assert.equal(incAfterDup.failure_count, 1);

    // 5. Conflicting duplicate -> 409 CONFLICT
    const conflictRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify({
        workflow: { id: 'wf-n8n-1', name: 'Attendance Sync' },
        execution: {
          id: 'n8n-exec-1',
          status: 'success',
          startedAt: '2026-01-01T00:00:00.000Z',
          stoppedAt: '2026-01-01T00:00:03.000Z',
        },
      }),
    });
    assert.equal(conflictRes.status, 409);

    // 6. Recovery success event -> resolves the failure incident
    const successRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_SECRET,
      },
      body: JSON.stringify({
        workflow: { id: 'wf-n8n-1', name: 'Attendance Sync' },
        execution: {
          id: 'n8n-exec-2',
          status: 'success',
          startedAt: '2026-01-01T00:05:00.000Z',
          stoppedAt: '2026-01-01T00:05:02.000Z',
        },
      }),
    });
    assert.equal(successRes.status, 201);
    const successBody = (await successRes.json()) as { resolvedIncidentIds: number[] };
    assert.deepEqual(successBody.resolvedIncidentIds, [failBody.failureIncidentId]);

    // Verify neither secret nor PII ever entered logs
    const serializedLogs = JSON.stringify(logEntries);
    assert.equal(serializedLogs.includes(TEST_SECRET), false);
    assert.equal(serializedLogs.includes('syn_secret_98765'), false);
    assert.equal(serializedLogs.includes('alice@example.com'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

test('POST /webhooks/n8n derives real duration from timestamps, enforces delay boundaries, and rejects missing/malformed timestamps', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const { logger } = createCapturingLogger();
  const telegramSent: string[] = [];

  const { createBackendRuntime } = await import('../src/app.js');
  const runtime = await createBackendRuntime({
    db,
    logger,
    n8nWebhookSecret: TEST_SECRET,
    telegramConfig: {
      botToken: '123456:synthetic-bot-token',
      defaultChatId: '-100999888777',
      apiBaseUrl: 'https://api.telegram.org',
      timeoutMs: 5000,
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
      if (body.text) telegramSent.push(body.text);
      return new Response(JSON.stringify({ ok: true, result: { message_id: telegramSent.length } }), { status: 200 });
    },
    keyFilePath: null,
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = runtime.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const send = (body: unknown) =>
    fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': TEST_SECRET },
      body: JSON.stringify(body),
    });

  try {
    // 1. Distinct startedAt & stoppedAt produce exact duration (45,000 ms)
    const normalRes = await send({
      workflow: { id: 'wf-ts', name: 'Timestamp Flow' },
      execution: {
        id: 'ts-45s',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
        stoppedAt: '2026-01-01T00:00:45.000Z',
      },
    });
    assert.equal(normalRes.status, 201);
    const normalRow = (await db.get(
      'SELECT duration_ms, is_delayed, completed_at FROM executions WHERE external_execution_id = ?',
      ['ts-45s']
    )) as { duration_ms: number | null; is_delayed: number; completed_at: string | null };
    assert.equal(normalRow.duration_ms, 45_000);
    assert.equal(normalRow.is_delayed, 0);

    // 2. Duration below threshold (299,999 ms) -> NOT delayed, no delay incident
    const belowRes = await send({
      workflow: { id: 'wf-ts', name: 'Timestamp Flow' },
      execution: {
        id: 'ts-below',
        status: 'success',
        startedAt: '2026-01-01T00:10:00.000Z',
        stoppedAt: '2026-01-01T00:14:59.999Z',
      },
    });
    assert.equal(belowRes.status, 201);
    const belowBody = (await belowRes.json()) as { isDelayed: boolean; delayIncidentId: number | null };
    assert.equal(belowBody.isDelayed, false);
    assert.equal(belowBody.delayIncidentId, null);

    // 3. Duration exactly at threshold (300,000 ms) -> strict '>' boundary -> NOT delayed
    const exactRes = await send({
      workflow: { id: 'wf-ts', name: 'Timestamp Flow' },
      execution: {
        id: 'ts-exact',
        status: 'success',
        startedAt: '2026-01-01T00:20:00.000Z',
        stoppedAt: '2026-01-01T00:25:00.000Z',
      },
    });
    assert.equal(exactRes.status, 201);
    const exactBody = (await exactRes.json()) as { isDelayed: boolean; delayIncidentId: number | null };
    assert.equal(exactBody.isDelayed, false);
    assert.equal(exactBody.delayIncidentId, null);
    assert.equal(telegramSent.length, 0);

    // 4. Duration above threshold (300,001 ms) -> DELAY incident + Telegram alert
    const aboveRes = await send({
      workflow: { id: 'wf-ts', name: 'Timestamp Flow' },
      execution: {
        id: 'ts-above',
        status: 'error',
        startedAt: '2026-01-01T00:30:00.000Z',
        stoppedAt: '2026-01-01T00:35:00.001Z',
        error: { message: 'HTTP 503 slow upstream failure' },
      },
    });
    assert.equal(aboveRes.status, 201);
    const aboveBody = (await aboveRes.json()) as { isDelayed: boolean; delayIncidentId: number | null };
    assert.equal(aboveBody.isDelayed, true);
    assert.ok(aboveBody.delayIncidentId !== null);
    assert.equal(telegramSent.length, 1);
    assert.match(telegramSent[0], /RUNNING LATE/);

    // 5a. Omitted stoppedAt (null) preserves duration_ms = null (never fabricates 0 ms)
    const noStopRes = await send({
      workflow: { id: 'wf-ts', name: 'Timestamp Flow' },
      execution: {
        id: 'ts-null-stop',
        status: 'error',
        startedAt: '2026-01-01T00:40:00.000Z',
        stoppedAt: null,
        error: { message: 'HTTP 503 failure without stoppedAt' },
      },
    });
    assert.equal(noStopRes.status, 201);
    const noStopRow = (await db.get(
      'SELECT duration_ms, completed_at FROM executions WHERE external_execution_id = ?',
      ['ts-null-stop']
    )) as { duration_ms: number | null; completed_at: string | null };
    assert.equal(noStopRow.completed_at, null);
    assert.equal(noStopRow.duration_ms, null);

    // 5b. Missing, numeric, empty, or malformed timestamps -> 400 BAD_REQUEST, zero DB writes
    const invalidPayloads = [
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-missing-start', status: 'error' } },
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-num-start', status: 'error', startedAt: 123 } },
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-str-start', status: 'error', startedAt: 'not-a-timestamp' } },
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-empty-stop', status: 'error', startedAt: '2026-01-01T00:00:00.000Z', stoppedAt: '' } },
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-str-stop', status: 'error', startedAt: '2026-01-01T00:00:00.000Z', stoppedAt: 'bad-stop' } },
      { workflow: { id: 'wf-ts', name: 'Timestamp Flow' }, execution: { id: 'bad-num-stop', status: 'error', startedAt: '2026-01-01T00:00:00.000Z', stoppedAt: 456 } },
    ];
    for (const payload of invalidPayloads) {
      const badRes = await send(payload);
      assert.equal(badRes.status, 400);
    }
    const badCount = (await db.get(
      "SELECT COUNT(*) AS count FROM executions WHERE external_execution_id LIKE 'bad-%'"
    )) as { count: number };
    assert.equal(badCount.count, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
