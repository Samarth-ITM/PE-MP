import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrations.js';
import { mapZapierPayloadToExecutionInput } from '../src/integrations/zapierAdapter.js';
import type { Logger } from '../src/utils/logger.js';

const TEST_ZAPIER_SECRET = 'synthetic-zapier-webhook-secret';
const TEST_N8N_SECRET = 'synthetic-n8n-webhook-secret';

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

function startZapierTestServer(
  zapierWebhookSecret: string | null = TEST_ZAPIER_SECRET,
  n8nWebhookSecret: string | null = TEST_N8N_SECRET
): Promise<{
  db: ReturnType<typeof openDatabase>;
  server: http.Server;
  baseUrl: string;
  logEntries: Array<{ level: string; message: string; meta?: Record<string, unknown> }>;
}> {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const { logger, entries } = createCapturingLogger();
  const app = createApp({
    db,
    logger,
    n8nWebhookSecret,
    zapierWebhookSecret,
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

test('mapZapierPayloadToExecutionInput maps nested and snake_case Zapier payloads and rejects invalid ones', () => {
  const nested = mapZapierPayloadToExecutionInput({
    zap: { id: 88, title: 'CRM Sync' },
    attempt: {
      id: 'att-501',
      status: 'halted',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:06.000Z',
    },
    error: { message: 'HTTP 429 rate limit exceeded' },
  });
  assert.equal(nested.sourcePlatform, 'zapier');
  assert.equal(nested.externalWorkflowId, '88');
  assert.equal(nested.workflowName, 'CRM Sync');
  assert.equal(nested.externalExecutionId, 'att-501');
  assert.equal(nested.status, 'FAILED');
  assert.equal(nested.completedAt, '2026-01-01T00:00:06.000Z');
  assert.equal(nested.errorMessage, 'HTTP 429 rate limit exceeded');

  const snakeFlat = mapZapierPayloadToExecutionInput({
    zap_id: 'zap-flat',
    zap_name: 'Order Alert',
    attempt_id: 'att-flat',
    status: 'completed',
    started_at: '2026-01-01T00:00:00.000Z',
    duration_seconds: 310,
  });
  assert.equal(snakeFlat.sourcePlatform, 'zapier');
  assert.equal(snakeFlat.status, 'SUCCESS');
  assert.equal(snakeFlat.durationMs, 310_000);

  const emptyErrorMsg = mapZapierPayloadToExecutionInput({
    zap: { id: 89, title: 'Template Success' },
    attempt: {
      id: 'att-empty-err',
      status: 'success',
      startedAt: '2026-01-01T00:00:00.000Z',
    },
    error: { message: '' },
  });
  assert.equal(emptyErrorMsg.status, 'SUCCESS');
  assert.equal(emptyErrorMsg.errorMessage, null);

  assert.throws(() => mapZapierPayloadToExecutionInput(['invalid']), /JSON object/);
  assert.throws(
    () =>
      mapZapierPayloadToExecutionInput({
        platform: 'n8n',
        zapId: '1',
        zapName: 'Wrong',
        executionId: '2',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
      }),
    /must be "zapier"/
  );
  assert.throws(
    () =>
      mapZapierPayloadToExecutionInput({
        zapId: '1',
        zapName: 'Bad Status',
        executionId: '2',
        status: 'paused',
        startedAt: '2026-01-01T00:00:00.000Z',
      }),
    /Unsupported Zapier execution status/
  );
});

test('POST /webhooks/zapier enforces authentication and fails closed when unconfigured', async () => {
  const unconfigured = await startZapierTestServer(null);
  try {
    const res = await fetch(`${unconfigured.baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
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

  const configured = await startZapierTestServer(TEST_ZAPIER_SECRET);
  try {
    const missingAuth = await fetch(`${configured.baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missingAuth.status, 401);

    const wrongAuth = await fetch(`${configured.baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'wrong-zapier-secret',
      },
      body: JSON.stringify({}),
    });
    assert.equal(wrongAuth.status, 401);

    const bearerOk = await fetch(`${configured.baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TEST_ZAPIER_SECRET}`,
      },
      body: JSON.stringify({
        zapId: 'zap-bearer',
        zapName: 'Bearer Zap',
        executionId: 'zap-exec-auth-1',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 900,
      }),
    });
    assert.equal(bearerOk.status, 201);

    const serializedLogs = JSON.stringify(configured.logEntries);
    assert.equal(serializedLogs.includes(TEST_ZAPIER_SECRET), false);
    assert.equal(serializedLogs.includes('wrong-zapier-secret'), false);
  } finally {
    await new Promise<void>((resolve) => configured.server.close(() => resolve()));
    configured.db.close();
  }
});

test('POST /webhooks/zapier handles valid payloads, malformed inputs, duplicates, conflicts, redaction, and n8n isolation', async () => {
  const { db, server, baseUrl, logEntries } = await startZapierTestServer(
    TEST_ZAPIER_SECRET,
    TEST_N8N_SECRET
  );

  try {
    const badJson = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const missingFields = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify({
        zap: { id: 'zap-1' },
      }),
    });
    assert.equal(missingFields.status, 400);
    const missingBody = (await missingFields.json()) as { error: { code: string } };
    assert.equal(missingBody.error.code, 'BAD_REQUEST');

    const failurePayload = {
      zap: { id: 'shared-wf-1', title: 'CRM Lead Sync' },
      attempt: {
        id: 'shared-exec-1',
        status: 'halted',
        startedAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:00:04.000Z',
      },
      error: {
        message:
          'HTTP 503 upstream failure api_key=syn_zap_secret_123 Authorization: Bearer tok_zap_456 for bob@example.com +1-555-987-6543',
      },
    };

    const failRes = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify(failurePayload),
    });
    assert.equal(failRes.status, 201);
    const failBody = (await failRes.json()) as {
      accepted: boolean;
      duplicate: boolean;
      sourcePlatform: string;
      status: string;
      failureIncidentId: number;
      failureIncidentSeverity: string;
    };
    assert.equal(failBody.accepted, true);
    assert.equal(failBody.duplicate, false);
    assert.equal(failBody.sourcePlatform, 'zapier');
    assert.equal(failBody.status, 'FAILED');
    assert.equal(failBody.failureIncidentSeverity, 'DEGRADED');

    // Stored execution & incident must be sanitized
    const execRow = db
      .prepare(
        "SELECT sanitized_error_message, error_category FROM executions WHERE source_platform = 'zapier' AND external_execution_id = ?"
      )
      .get('shared-exec-1') as { sanitized_error_message: string; error_category: string };
    assert.equal(execRow.error_category, 'http_503');
    assert.equal(execRow.sanitized_error_message.includes('syn_zap_secret_123'), false);
    assert.equal(execRow.sanitized_error_message.includes('tok_zap_456'), false);
    assert.equal(execRow.sanitized_error_message.includes('bob@example.com'), false);
    assert.equal(execRow.sanitized_error_message.includes('555-987-6543'), false);
    assert.match(execRow.sanitized_error_message, /\[REDACTED\]/);

    const incRow = db
      .prepare('SELECT failure_count, sanitized_diagnostic_error FROM incidents WHERE id = ?')
      .get(failBody.failureIncidentId) as {
      failure_count: number;
      sanitized_diagnostic_error: string;
    };
    assert.equal(incRow.failure_count, 1);
    assert.equal(incRow.sanitized_diagnostic_error.includes('syn_zap_secret_123'), false);

    // Identical duplicate -> 200 duplicate: true, failure_count stays 1
    const dupRes = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify(failurePayload),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = (await dupRes.json()) as { duplicate: boolean };
    assert.equal(dupBody.duplicate, true);

    const incAfterDup = db
      .prepare('SELECT failure_count FROM incidents WHERE id = ?')
      .get(failBody.failureIncidentId) as { failure_count: number };
    assert.equal(incAfterDup.failure_count, 1);

    // Conflicting duplicate -> 409 CONFLICT
    const conflictRes = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify({
        zap: { id: 'shared-wf-1', title: 'CRM Lead Sync' },
        attempt: {
          id: 'shared-exec-1',
          status: 'success',
          startedAt: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:04.000Z',
        },
      }),
    });
    assert.equal(conflictRes.status, 409);

    // Same external IDs arriving on n8n stay completely isolated from Zapier
    const n8nSameIdRes = await fetch(`${baseUrl}/webhooks/n8n`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_N8N_SECRET,
      },
      body: JSON.stringify({
        workflowId: 'shared-wf-1',
        workflowName: 'n8n Flow With Same ID',
        executionId: 'shared-exec-1',
        status: 'success',
        startedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 1000,
      }),
    });
    assert.equal(n8nSameIdRes.status, 201);

    // Zapier incident remains OPEN until Zapier itself recovers
    const zapIncStillOpen = db
      .prepare('SELECT status FROM incidents WHERE id = ?')
      .get(failBody.failureIncidentId) as { status: string };
    assert.equal(zapIncStillOpen.status, 'OPEN');

    // Zapier recovery resolves the Zapier incident
    const recoverRes = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify({
        zap_id: 'shared-wf-1',
        zap_name: 'CRM Lead Sync',
        execution_id: 'zap-exec-2',
        status: 'success',
        started_at: '2026-01-01T00:05:00.000Z',
        duration_ms: 800,
      }),
    });
    assert.equal(recoverRes.status, 201);
    const recoverBody = (await recoverRes.json()) as { resolvedIncidentIds: number[] };
    assert.deepEqual(recoverBody.resolvedIncidentIds, [failBody.failureIncidentId]);

    // Verify Zapier space-separated UTC timestamps (zap_meta_utc_iso) + empty error.message work cleanly
    const spaceTimestampRes = await fetch(`${baseUrl}/webhooks/zapier`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': TEST_ZAPIER_SECRET,
      },
      body: JSON.stringify({
        zap: { id: 'shared-wf-1', title: 'CRM Lead Sync' },
        attempt: {
          id: 'zap-exec-space-ts',
          status: 'success',
          startedAt: '2026-12-08 09:19:51Z',
          completedAt: '2026-12-08 09:19:51Z',
        },
        error: { message: '' },
      }),
    });
    assert.equal(spaceTimestampRes.status, 201);

    // Verify neither secrets nor PII leaked into logs
    const serializedLogs = JSON.stringify(logEntries);
    assert.equal(serializedLogs.includes(TEST_ZAPIER_SECRET), false);
    assert.equal(serializedLogs.includes(TEST_N8N_SECRET), false);
    assert.equal(serializedLogs.includes('syn_zap_secret_123'), false);
    assert.equal(serializedLogs.includes('bob@example.com'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
