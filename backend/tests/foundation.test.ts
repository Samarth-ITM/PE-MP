import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { checkDatabaseHealth, openDatabase } from '../src/db/connection.js';
import { MIGRATIONS, runMigrations } from '../src/db/migrations.js';
import { createLogger } from '../src/utils/logger.js';

function startTestServer(db: ReturnType<typeof openDatabase>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const logger = createLogger('error');
  const app = createApp({ db, logger });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Unexpected server address');
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

test('loadConfig validates defaults and rejects invalid PORT', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.databasePath, './data/monitor.db');
  assert.equal(cfg.nodeEnv, 'development');

  assert.throws(() => loadConfig({ PORT: 'not-a-number' }), /Invalid PORT/);
});

test('database initializes from clean state and migrations are idempotent', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-db-test-'));
  const dbPath = path.join(tempDir, 'monitor.db');

  try {
    const db = openDatabase(dbPath);
    const firstRun = runMigrations(db);
    assert.deepEqual(firstRun, [1, 2, 3, 4, 5, 6, 7]);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as Array<{ name: string }>;

    assert.deepEqual(
      tables.map((t) => t.name),
      [
        'agent_tokens',
        'alert_attempts',
        'app_settings',
        'executions',
        'incident_executions',
        'incidents',
        'retry_attempts',
        'retry_states',
        'schema_migrations',
        'sessions',
        'users',
        'workflows',
      ]
    );

    // Seed a workflow and confirm re-running migrations preserves data without duplicating schema
    db.prepare(
      "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-1', 'Attendance Sync')"
    ).run();

    const secondRun = runMigrations(db);
    assert.deepEqual(secondRun, []);

    const health = checkDatabaseHealth(db);
    assert.equal(health.connected, true);
    assert.equal(health.schemaVersion, 7);

    const workflowCount = db
      .prepare('SELECT COUNT(*) AS count FROM workflows')
      .get() as { count: number };
    assert.equal(workflowCount.count, 1);

    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('schema enforces platform+workflow identity, independent delay flag, and foreign keys', () => {
  const db = openDatabase(':memory:');
  runMigrations(db);

  // Same external_workflow_id on different platforms is allowed
  const n8nWf = db
    .prepare(
      "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-100', 'n8n Flow')"
    )
    .run();
  const zapierWf = db
    .prepare(
      "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('zapier', 'wf-100', 'Zapier Flow')"
    )
    .run();

  // Duplicate (source_platform, external_workflow_id) is rejected
  assert.throws(() => {
    db.prepare(
      "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-100', 'Duplicate')"
    ).run();
  });

  // Slow successful execution preserves SUCCESS status and independent is_delayed flag
  const exec = db
    .prepare(
      `INSERT INTO executions (
        workflow_id, source_platform, external_execution_id, status, is_delayed,
        started_at, completed_at, duration_ms, received_at
      ) VALUES (?, 'n8n', 'exec-1', 'SUCCESS', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:06:00.000Z', 360000, '2026-01-01T00:06:01.000Z')`
    )
    .run(Number(n8nWf.lastInsertRowid));

  const storedExec = db
    .prepare('SELECT status, is_delayed FROM executions WHERE id = ?')
    .get(Number(exec.lastInsertRowid)) as { status: string; is_delayed: number };
  assert.equal(storedExec.status, 'SUCCESS');
  assert.equal(storedExec.is_delayed, 1);

  // Retry state, incident, incident_executions, and alert_attempts link cleanly
  db.prepare(
    `INSERT INTO retry_states (
      original_execution_id, workflow_id, is_retryable, attempt_count, max_attempts, status, scheduled_retry_at
    ) VALUES (?, ?, 1, 0, 2, 'SCHEDULED', '2026-01-01T00:06:31.000Z')`
  ).run(Number(exec.lastInsertRowid), Number(n8nWf.lastInsertRowid));

  const incident = db
    .prepare(
      `INSERT INTO incidents (
        workflow_id, error_category, status, first_failure_at, latest_failure_at, sanitized_diagnostic_error
      ) VALUES (?, 'timeout', 'OPEN', '2026-01-01T00:06:00.000Z', '2026-01-01T00:06:00.000Z', 'Connection timed out with token=[REDACTED]')`
    )
    .run(Number(zapierWf.lastInsertRowid));

  db.prepare(
    'INSERT INTO incident_executions (incident_id, execution_id) VALUES (?, ?)'
  ).run(Number(incident.lastInsertRowid), Number(exec.lastInsertRowid));

  db.prepare(
    `INSERT INTO alert_attempts (
      incident_id, workflow_id, channel, trigger_reason, delivery_status, attempted_at
    ) VALUES (?, ?, 'telegram', 'critical_incident', 'PENDING', '2026-01-01T00:06:02.000Z')`
  ).run(Number(incident.lastInsertRowid), Number(zapierWf.lastInsertRowid));

  db.close();
});

test('health endpoint validates queries, checks DB connectivity, and handles errors safely', async () => {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const { server, baseUrl } = await startTestServer(db);

  try {
    const okRes = await fetch(`${baseUrl}/health`);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      status: string;
      database: { connected: boolean; schemaVersion?: number };
    };
    assert.equal(okBody.status, 'ok');
    assert.equal(okBody.database.connected, true);

    const detailsRes = await fetch(`${baseUrl}/health?details=true`);
    assert.equal(detailsRes.status, 200);
    const detailsBody = (await detailsRes.json()) as {
      status: string;
      database: { connected: boolean; schemaVersion: number };
    };
    assert.equal(detailsBody.database.schemaVersion, 7);

    const badQueryRes = await fetch(`${baseUrl}/health?details=maybe`);
    assert.equal(badQueryRes.status, 400);
    const badQueryBody = (await badQueryRes.json()) as { error: { code: string } };
    assert.equal(badQueryBody.error.code, 'BAD_REQUEST');

    const notFoundRes = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    const notFoundBody = (await notFoundRes.json()) as { error: { code: string } };
    assert.equal(notFoundBody.error.code, 'NOT_FOUND');

    const badJsonRes = await fetch(`${baseUrl}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { error: { code: string } };
    assert.equal(badJsonBody.error.code, 'INVALID_JSON');

    // Simulate database unavailability
    db.close();
    const unavailableRes = await fetch(`${baseUrl}/health`);
    assert.equal(unavailableRes.status, 503);
    const unavailableBody = (await unavailableRes.json()) as { error: { code: string } };
    assert.equal(unavailableBody.error.code, 'SERVICE_UNAVAILABLE');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('existing Phase 1 database upgrades cleanly to Phase 2 without data loss', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-p1-upgrade-'));
  const dbPath = path.join(tempDir, 'phase1.db');

  try {
    const db = openDatabase(dbPath);
    db.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
    const m1 = MIGRATIONS[0];
    db.exec(m1.sql);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
      m1.version,
      m1.name
    );

    const wf = db
      .prepare(
        "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-legacy', 'Legacy Flow')"
      )
      .run();
    db.prepare(
      `INSERT INTO incidents (
        workflow_id, error_category, status, severity, first_failure_at, latest_failure_at
      ) VALUES (?, 'timeout', 'OPEN', 'DEGRADED', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
    ).run(Number(wf.lastInsertRowid));

    const applied = runMigrations(db);
    assert.deepEqual(applied, [2, 3, 4, 5, 6, 7]);
    assert.equal(checkDatabaseHealth(db).schemaVersion, 7);

    const row = db
      .prepare('SELECT error_category, incident_type, status FROM incidents')
      .get() as { error_category: string; incident_type: string; status: string };
    assert.equal(row.error_category, 'timeout');
    assert.equal(row.incident_type, 'FAILURE');
    assert.equal(row.status, 'OPEN');

    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
