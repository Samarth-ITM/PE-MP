import type { Db } from '../src/db/db.js';
import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import dotenv from 'dotenv';
import { loadConfig } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrations.js';
import { BadRequestError, ConflictError, NotFoundError } from '../src/errors/httpErrors.js';
import { MonitoringService } from '../src/services/monitoringService.js';
import { createLogger } from '../src/utils/logger.js';
import { normalizeErrorCategory, sanitizeDiagnosticText } from '../src/utils/sanitizer.js';

async function createTestService(dbPath = ':memory:'): Promise<{
  db: Db;
  service: MonitoringService;
}> {
  const db = await openTestDatabase(dbPath);
  await runMigrations(db);
  const config = loadConfig({});
  const logger = createLogger('error');
  const service = new MonitoringService(db, config.monitoring, logger);
  return { db, service };
}

test('sanitizes secrets and personal data while preserving diagnostic context', () => {
  const raw =
    'HTTP 503 from https://admin:superpass@api.example.com/v1?api_key=secret123 Authorization: Bearer abcdefghij12345 https://api.telegram.org/bot123456:SYNTHETIC_TELEGRAM_SECRET_999/sendMessage user alice@example.com phone +1-555-234-5678';
  const cleaned = sanitizeDiagnosticText(raw);

  assert.equal(cleaned.includes('superpass'), false);
  assert.equal(cleaned.includes('secret123'), false);
  assert.equal(cleaned.includes('abcdefghij12345'), false);
  assert.equal(cleaned.includes('SYNTHETIC_TELEGRAM_SECRET_999'), false);
  assert.equal(cleaned.includes('alice@example.com'), false);
  assert.equal(cleaned.includes('555-234-5678'), false);
  assert.match(cleaned, /HTTP 503/);
  assert.match(cleaned, /\[REDACTED\]/);

  assert.equal(normalizeErrorCategory(null, 'HTTP 503 service unavailable'), 'http_503');
  assert.equal(normalizeErrorCategory('Custom Error/Type', null), 'custom_error_type');
});

test('.env.example loads cleanly without validation errors', () => {
  const envExamplePath = path.resolve('.env.example');
  const parsed = dotenv.parse(fs.readFileSync(envExamplePath, 'utf8'));
  const cfg = loadConfig(parsed);
  assert.equal(cfg.port, 3000);
  assert.equal(cfg.ai.provider, 'disabled');
  assert.equal(cfg.ai.endpoint, null);
  assert.equal(cfg.telegram.botToken, null);
});

test('validates execution inputs at service boundary and prevents storing unsanitized secrets', async () => {
  const { db, service } = await createTestService();

  try {
    await assert.rejects(
      () =>
        service.recordAndEvaluateExecution({
          sourcePlatform: 'other' as 'n8n',
          externalWorkflowId: 'wf-1',
          workflowName: 'Test',
          externalExecutionId: 'e-1',
          status: 'SUCCESS',
          startedAt: '2026-01-01T00:00:00.000Z',
        }),
      BadRequestError
    );

    await assert.rejects(
      () =>
        service.recordAndEvaluateExecution({
          sourcePlatform: 'n8n',
          externalWorkflowId: 'wf-1',
          workflowName: 'Test',
          externalExecutionId: 'e-2',
          status: 'SUCCESS',
          startedAt: '2026-01-01T00:05:00.000Z',
          completedAt: '2026-01-01T00:00:00.000Z',
        }),
      BadRequestError
    );

    const res = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-sec',
      workflowName: 'Secret Test',
      externalExecutionId: 'e-sec',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:02.000Z',
      errorMessage: 'HTTP 401 failed with token=sk-secretvalue123456 for user bob@corp.org',
    });

    assert.equal(res.execution.sanitizedErrorMessage?.includes('sk-secretvalue123456'), false);
    assert.equal(res.execution.sanitizedErrorMessage?.includes('bob@corp.org'), false);
    assert.equal(
      res.failureIncident?.sanitizedDiagnosticError?.includes('sk-secretvalue123456'),
      false
    );
  } finally {
    db.close();
  }
});

test('handles idempotent duplicates and rejects conflicting duplicates', async () => {
  const { db, service } = await createTestService();

  try {
    const first = await service.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-dup',
      workflowName: 'Invoice Sync',
      externalExecutionId: 'exec-1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:05.000Z',
      errorMessage: 'HTTP 503 service unavailable',
    });
    assert.equal(first.duplicate, false);
    assert.equal(first.failureIncident?.failureCount, 1);

    const duplicate = await service.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-dup',
      workflowName: 'Invoice Sync',
      externalExecutionId: 'exec-1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:05.000Z',
      errorMessage: 'HTTP 503 service unavailable',
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal((await service.listIncidentsForWorkflow('zapier', 'wf-dup'))[0].failureCount, 1);

    await assert.rejects(
      () =>
        service.recordAndEvaluateExecution({
          sourcePlatform: 'zapier',
          externalWorkflowId: 'wf-dup',
          workflowName: 'Invoice Sync',
          externalExecutionId: 'exec-1',
          status: 'SUCCESS',
          startedAt: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:05.000Z',
        }),
      ConflictError
    );

    await assert.rejects(
      () =>
        service.recordAndEvaluateExecution({
          sourcePlatform: 'zapier',
          externalWorkflowId: 'wf-other',
          workflowName: 'Other Flow',
          externalExecutionId: 'exec-1',
          status: 'FAILED',
          startedAt: '2026-01-01T00:00:00.000Z',
          completedAt: '2026-01-01T00:00:05.000Z',
          errorMessage: 'HTTP 503 service unavailable',
        }),
      ConflictError
    );

    // Original record remained intact
    const stored = await service.getExecutionByExternalId('zapier', 'exec-1');
    assert.equal(stored?.status, 'FAILED');
  } finally {
    db.close();
  }
});

test('detects delays on completed and overdue RUNNING executions without escalating delay to CRITICAL', async () => {
  const { db, service } = await createTestService();

  try {
    // Exactly 300s (300000ms) does NOT exceed threshold
    const onBoundary = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-delay',
      workflowName: 'Slow Sync',
      externalExecutionId: 'exec-300s',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 300_000,
    });
    assert.equal(onBoundary.execution.status, 'SUCCESS');
    assert.equal(onBoundary.execution.isDelayed, false);
    assert.equal(onBoundary.delayIncident, null);

    // 300.001s (300001ms) exceeds threshold while keeping actual SUCCESS status
    const slowSuccess = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-delay',
      workflowName: 'Slow Sync',
      externalExecutionId: 'exec-301s',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:01:00.000Z',
      durationMs: 300_001,
    });
    assert.equal(slowSuccess.execution.status, 'SUCCESS');
    assert.equal(slowSuccess.execution.isDelayed, true);
    assert.equal(slowSuccess.delayIncident?.incidentType, 'DELAY');
    assert.equal(slowSuccess.delayIncident?.severity, 'DEGRADED');

    // Overdue RUNNING execution evaluated deterministically
    await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-delay',
      workflowName: 'Slow Sync',
      externalExecutionId: 'exec-running',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:02:00.000Z',
    });

    // At 300s elapsed -> not overdue yet
    const notYet = await service.evaluateOverdueRunningExecutions(
      new Date('2026-01-01T00:07:00.000Z')
    );
    assert.equal(notYet.markedDelayedCount, 0);

    // At 301s elapsed -> marked DELAYED and updates delay incident
    const overdue = await service.evaluateOverdueRunningExecutions(
      new Date('2026-01-01T00:07:01.000Z')
    );
    assert.equal(overdue.markedDelayedCount, 1);
    assert.equal(overdue.executions[0].status, 'DELAYED');
    assert.equal(overdue.executions[0].isDelayed, true);
    assert.equal(overdue.delayIncidents[0].severity, 'DEGRADED');
    assert.equal(overdue.delayIncidents[0].failureCount, 2);

    // A 3rd delay within 10 minutes must STILL remain DEGRADED (not CRITICAL)
    const thirdDelay = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-delay',
      workflowName: 'Slow Sync',
      externalExecutionId: 'exec-305s',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:08:00.000Z',
      durationMs: 305_000,
    });
    assert.equal(thirdDelay.delayIncident?.failureCount, 3);
    assert.equal(thirdDelay.delayIncident?.severity, 'DEGRADED');
  } finally {
    db.close();
  }
});

test('groups incidents by platform+workflow+category and escalates to CRITICAL only within 10-minute window', async () => {
  const { db, service } = await createTestService();

  try {
    // 1st failure -> DEGRADED
    const f1 = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID n8n',
      externalExecutionId: 'n8n-f1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      errorMessage: 'Connection timed out',
    });
    assert.equal(f1.failureIncident?.severity, 'DEGRADED');
    assert.equal(f1.failureIncident?.errorCategory, 'timeout');

    // Same externalWorkflowId on Zapier stays completely isolated
    const zap = await service.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID Zapier',
      externalExecutionId: 'zap-f1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:01:00.000Z',
      errorMessage: 'Connection timed out',
    });
    assert.notEqual(zap.workflow.id, f1.workflow.id);
    assert.notEqual(zap.failureIncident?.id, f1.failureIncident?.id);

    // 2nd failure at +5m -> still DEGRADED, same incident
    const f2 = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID n8n',
      externalExecutionId: 'n8n-f2',
      status: 'FAILED',
      startedAt: '2026-01-01T00:05:00.000Z',
      errorMessage: 'Request timed out',
    });
    assert.equal(f2.failureIncident?.id, f1.failureIncident?.id);
    assert.equal(f2.failureIncident?.failureCount, 2);
    assert.equal(f2.failureIncident?.severity, 'DEGRADED');

    // 3rd failure at +10m01s -> outside 10-minute window from f1 -> stays DEGRADED
    const f3Outside = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID n8n',
      externalExecutionId: 'n8n-f3-out',
      status: 'FAILED',
      startedAt: '2026-01-01T00:10:01.000Z',
      errorMessage: 'Connection timed out',
    });
    assert.equal(f3Outside.failureIncident?.id, f1.failureIncident?.id);
    assert.equal(f3Outside.failureIncident?.failureCount, 3);
    assert.equal(f3Outside.failureIncident?.severity, 'DEGRADED');

    // 4th failure at +15m00s -> f2 (05:00), f3 (10:01), f4 (15:00) are within exactly 10m -> CRITICAL
    const f4Boundary = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID n8n',
      externalExecutionId: 'n8n-f4-in',
      status: 'FAILED',
      startedAt: '2026-01-01T00:15:00.000Z',
      errorMessage: 'Connection timed out',
    });
    assert.equal(f4Boundary.failureIncident?.id, f1.failureIncident?.id);
    assert.equal(f4Boundary.failureIncident?.failureCount, 4);
    assert.equal(f4Boundary.failureIncident?.severity, 'CRITICAL');

    // Separate category 'execution_delay' as a FAILURE incident stays distinct from DELAY incident
    const delayNamedFailure = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-shared',
      workflowName: 'Shared ID n8n',
      externalExecutionId: 'n8n-delay-cat',
      status: 'FAILED',
      startedAt: '2026-01-01T00:16:00.000Z',
      durationMs: 350_000,
      errorCategory: 'execution_delay',
      errorMessage: 'Upstream reported execution_delay error',
    });
    assert.equal(delayNamedFailure.failureIncident?.incidentType, 'FAILURE');
    assert.equal(delayNamedFailure.delayIncident?.incidentType, 'DELAY');
    assert.notEqual(
      delayNamedFailure.failureIncident?.id,
      delayNamedFailure.delayIncident?.id
    );
  } finally {
    db.close();
  }
});

test('resolves only matching incident category on recovery and supports manual resolution', async () => {
  const { db, service } = await createTestService();

  try {
    const fTimeout = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-f1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      errorMessage: 'Connection timed out',
    });
    const fAuth = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-f2',
      status: 'FAILED',
      startedAt: '2026-01-01T00:01:00.000Z',
      errorMessage: 'HTTP 401 unauthorized',
    });
    const slowSuccess = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-slow',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:02:00.000Z',
      durationMs: 350_000,
    });
    assert.equal(slowSuccess.delayIncident?.status, 'OPEN');

    // Recovering specifically 'timeout' must NOT resolve 'http_401' or the DELAY incident
    const recoverTimeout = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-ok-timeout',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:03:00.000Z',
      durationMs: 1_000,
      errorCategory: 'timeout',
    });
    assert.equal(recoverTimeout.resolvedIncidents.length, 1);
    assert.equal(recoverTimeout.resolvedIncidents[0].id, fTimeout.failureIncident?.id);
    assert.equal(recoverTimeout.resolvedIncidents[0].resolutionMethod, 'AUTOMATIC_RECOVERY');
    assert.equal(recoverTimeout.resolvedIncidents[0].recoveryExecutionId, recoverTimeout.execution.id);

    const authAfter = await service.getIncidentById(fAuth.failureIncident!.id);
    const delayAfter = await service.getIncidentById(slowSuccess.delayIncident!.id);
    assert.equal(authAfter?.status, 'OPEN');
    assert.equal(delayAfter?.status, 'OPEN');

    // Manual acknowledge and manual resolution on remaining auth incident
    const acked = await service.acknowledgeIncident(
      authAfter!.id,
      new Date('2026-01-01T00:04:00.000Z')
    );
    assert.equal(acked.status, 'ACKNOWLEDGED');
    assert.equal(acked.acknowledgedAt, '2026-01-01T00:04:00.000Z');

    const manuallyResolved = await service.resolveIncidentManually(
      authAfter!.id,
      'MANUAL_ROTATED_CREDENTIALS',
      new Date('2026-01-01T00:05:00.000Z')
    );
    assert.equal(manuallyResolved.status, 'RESOLVED');
    assert.equal(manuallyResolved.resolvedAt, '2026-01-01T00:05:00.000Z');
    assert.equal(manuallyResolved.resolutionMethod, 'MANUAL_ROTATED_CREDENTIALS');

    await assert.rejects(
      () => service.resolveIncidentManually(authAfter!.id),
      ConflictError
    );
    await assert.rejects(() => service.resolveIncidentManually(999999), NotFoundError);

    // Normal on-time SUCCESS now resolves the remaining DELAY incident
    const recoverDelay = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-ok-ontime',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:06:00.000Z',
      durationMs: 1_000,
    });
    assert.equal(recoverDelay.resolvedIncidents.length, 1);
    assert.equal(recoverDelay.resolvedIncidents[0].id, delayAfter?.id);
  } finally {
    db.close();
  }
});

test('calculates workflow health thresholds, latest-20 window, incident overrides, and UNKNOWN state', async () => {
  const { db, service } = await createTestService();

  try {
    // Unknown workflow throws NotFoundError
    await assert.rejects(() => service.getWorkflowHealth('n8n', 'missing'), NotFoundError);

    // Seed a workflow row with 0 executions -> UNKNOWN
    (await db.run("INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-empty', 'Empty')"));
    const emptyHealth = await service.getWorkflowHealth('n8n', 'wf-empty');
    assert.equal(emptyHealth.healthStatus, 'UNKNOWN');
    assert.equal(emptyHealth.successRate, null);
    assert.equal(emptyHealth.latestExecutionStatus, null);

    // Workflow with 15 SUCCESS + 5 FAILED (75% < 80% -> CRITICAL), then push out failures using 20-exec window
    for (let i = 1; i <= 5; i++) {
      await service.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-health',
        workflowName: 'Health Flow',
        externalExecutionId: `h-fail-${i}`,
        status: 'FAILED',
        startedAt: `2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`,
        errorMessage: 'HTTP 503 service unavailable',
      });
    }
    // Resolve the failure incident manually so we test pure success-rate boundaries
    const inc = (await service.listIncidentsForWorkflow('n8n', 'wf-health'))[0];
    await service.resolveIncidentManually(inc.id, 'MANUAL');

    for (let i = 1; i <= 15; i++) {
      await service.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-health',
        workflowName: 'Health Flow',
        externalExecutionId: `h-ok-${i}`,
        status: 'SUCCESS',
        startedAt: `2026-01-01T01:${String(i).padStart(2, '0')}:00.000Z`,
        durationMs: 1000,
      });
    }
    // 15/20 = 75% -> CRITICAL
    let health = await service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.evaluatedExecutions, 20);
    assert.equal(health.successRate, 75);
    assert.equal(health.healthStatus, 'CRITICAL');
    assert.equal(health.latestExecutionStatus, 'SUCCESS');

    // Add 1 more SUCCESS -> window of 20 now has 16/20 = 80% -> DEGRADED
    await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-health',
      workflowName: 'Health Flow',
      externalExecutionId: 'h-ok-16',
      status: 'SUCCESS',
      startedAt: '2026-01-01T02:01:00.000Z',
      durationMs: 1000,
    });
    health = await service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 80);
    assert.equal(health.healthStatus, 'DEGRADED');

    // Add 3 more SUCCESS -> window of 20 now has 19/20 = 95% -> HEALTHY
    for (let i = 17; i <= 19; i++) {
      await service.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-health',
        workflowName: 'Health Flow',
        externalExecutionId: `h-ok-${i}`,
        status: 'SUCCESS',
        startedAt: `2026-01-01T02:${String(i).padStart(2, '0')}:00.000Z`,
        durationMs: 1000,
      });
    }
    health = await service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 95);
    assert.equal(health.healthStatus, 'HEALTHY');

    // Even with >=95% historical success rate, a new active DEGRADED failure forces DEGRADED and shows latest FAILED
    const newFail = await service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-health',
      workflowName: 'Health Flow',
      externalExecutionId: 'h-fail-latest',
      status: 'FAILED',
      startedAt: '2026-01-01T03:00:00.000Z',
      errorMessage: 'HTTP 429 rate limit exceeded',
    });
    health = await service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 95);
    assert.equal(health.healthStatus, 'DEGRADED');
    assert.equal(health.latestExecutionStatus, 'FAILED');
    assert.equal(health.activeDegradedIncidents, 1);

    // Acknowledge stays active DEGRADED
    await service.acknowledgeIncident(newFail.failureIncident!.id);
    health = await service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.healthStatus, 'DEGRADED');
  } finally {
    db.close();
  }
});

test('persists monitoring and incident state across database close and reopen', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-p2-persist-'));
  const dbPath = path.join(tempDir, 'monitor.db');

  try {
    // Session 1: create failures and escalate to CRITICAL
    const session1 = await createTestService(dbPath);
    for (let i = 1; i <= 3; i++) {
      await session1.service.recordAndEvaluateExecution({
        sourcePlatform: 'zapier',
        externalWorkflowId: 'wf-persist',
        workflowName: 'Persistent Flow',
        externalExecutionId: `p-${i}`,
        status: 'FAILED',
        startedAt: `2026-01-01T00:0${i}:00.000Z`,
        errorMessage: 'HTTP 503 service unavailable',
      });
    }
    session1.db.close();

    // Session 2: reopen DB and verify state & automatic recovery
    const session2 = await createTestService(dbPath);
    const beforeHealth = await session2.service.getWorkflowHealth('zapier', 'wf-persist');
    assert.equal(beforeHealth.healthStatus, 'CRITICAL');
    assert.equal(beforeHealth.activeCriticalIncidents, 1);

    const recovery = await session2.service.recordAndEvaluateExecution({
      sourcePlatform: 'zapier',
      externalWorkflowId: 'wf-persist',
      workflowName: 'Persistent Flow',
      externalExecutionId: 'p-4-ok',
      status: 'SUCCESS',
      startedAt: '2026-01-01T00:05:00.000Z',
      durationMs: 500,
    });
    assert.equal(recovery.resolvedIncidents.length, 1);
    assert.equal(recovery.resolvedIncidents[0].severity, 'CRITICAL');
    assert.equal(recovery.resolvedIncidents[0].status, 'RESOLVED');

    const afterHealth = await session2.service.getWorkflowHealth('zapier', 'wf-persist');
    assert.equal(afterHealth.activeCriticalIncidents, 0);
    assert.equal(afterHealth.successRate, 25);
    assert.equal(afterHealth.healthStatus, 'CRITICAL');

    session2.db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('rolls back execution write if incident update fails mid-transaction', async () => {
  const { db, service } = await createTestService();

  try {
    // Inject a temporary trigger that forces an error when an incident is inserted
    if (db.dialect === 'postgres') {
      await db.exec(`
        CREATE FUNCTION fail_incident_insert() RETURNS trigger AS $fn$
        BEGIN RAISE EXCEPTION 'simulated incident failure'; END;
        $fn$ LANGUAGE plpgsql;
        CREATE TRIGGER fail_incident_insert BEFORE INSERT ON incidents
        FOR EACH ROW EXECUTE FUNCTION fail_incident_insert();
      `);
    } else {
      await db.exec(`
        CREATE TRIGGER fail_incident_insert
        BEFORE INSERT ON incidents
        BEGIN
          SELECT RAISE(ABORT, 'simulated incident failure');
        END;
      `);
    }

    await assert.rejects(() =>
      service.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-tx',
        workflowName: 'Tx Flow',
        externalExecutionId: 'tx-exec-1',
        status: 'FAILED',
        startedAt: '2026-01-01T00:00:00.000Z',
        errorMessage: 'HTTP 503 service unavailable',
      })
    );

    const exec = await service.getExecutionByExternalId('n8n', 'tx-exec-1');
    assert.equal(exec, null);
  } finally {
    db.close();
  }
});

test('a re-delivered run with only new timestamps is a duplicate; a changed outcome is still a conflict', async () => {
  const { db, service } = await createTestService();
  try {
    const first = {
      sourcePlatform: 'zapier' as const,
      externalWorkflowId: 'zap-redeliver',
      workflowName: 'Redelivery Flow',
      externalExecutionId: 'run-1',
      status: 'FAILED' as const,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:02.000Z',
      errorMessage: 'HTTP 502 gateway error',
    };
    const created = await service.recordAndEvaluateExecution(first);
    assert.equal(created.duplicate, false);

    // Same run, same outcome, new delivery timestamps (what Zapier Autoreplay sends).
    const again = await service.recordAndEvaluateExecution({
      ...first,
      startedAt: '2026-01-01T00:05:00.000Z',
      completedAt: '2026-01-01T00:05:01.000Z',
    });
    assert.equal(again.duplicate, true);
    const incidents = await service.listIncidentsForWorkflow('zapier', 'zap-redeliver');
    assert.equal(incidents[0]?.failureCount, 1, 'a re-delivery must not count as a second failure');

    // Same run id but a different outcome is not a re-delivery: reject it.
    await assert.rejects(() => service.recordAndEvaluateExecution({ ...first, status: 'SUCCESS', errorMessage: undefined }), ConflictError);
  } finally {
    db.close();
  }
});
