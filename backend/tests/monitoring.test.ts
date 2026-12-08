import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import dotenv from 'dotenv';
import { loadConfig } from '../src/config/env.js';
import { openDatabase } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrations.js';
import { BadRequestError, ConflictError, NotFoundError } from '../src/errors/httpErrors.js';
import { MonitoringService } from '../src/services/monitoringService.js';
import { createLogger } from '../src/utils/logger.js';
import { normalizeErrorCategory, sanitizeDiagnosticText } from '../src/utils/sanitizer.js';

function createTestService(dbPath = ':memory:'): {
  db: ReturnType<typeof openDatabase>;
  service: MonitoringService;
} {
  const db = openDatabase(dbPath);
  runMigrations(db);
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

test('validates execution inputs at service boundary and prevents storing unsanitized secrets', () => {
  const { db, service } = createTestService();

  try {
    assert.throws(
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

    assert.throws(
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

    const res = service.recordAndEvaluateExecution({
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

test('handles idempotent duplicates and rejects conflicting duplicates', () => {
  const { db, service } = createTestService();

  try {
    const first = service.recordAndEvaluateExecution({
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

    const duplicate = service.recordAndEvaluateExecution({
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
    assert.equal(service.listIncidentsForWorkflow('zapier', 'wf-dup')[0].failureCount, 1);

    assert.throws(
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

    assert.throws(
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
    const stored = service.getExecutionByExternalId('zapier', 'exec-1');
    assert.equal(stored?.status, 'FAILED');
  } finally {
    db.close();
  }
});

test('detects delays on completed and overdue RUNNING executions without escalating delay to CRITICAL', () => {
  const { db, service } = createTestService();

  try {
    // Exactly 300s (300000ms) does NOT exceed threshold
    const onBoundary = service.recordAndEvaluateExecution({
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
    const slowSuccess = service.recordAndEvaluateExecution({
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
    service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-delay',
      workflowName: 'Slow Sync',
      externalExecutionId: 'exec-running',
      status: 'RUNNING',
      startedAt: '2026-01-01T00:02:00.000Z',
    });

    // At 300s elapsed -> not overdue yet
    const notYet = service.evaluateOverdueRunningExecutions(
      new Date('2026-01-01T00:07:00.000Z')
    );
    assert.equal(notYet.markedDelayedCount, 0);

    // At 301s elapsed -> marked DELAYED and updates delay incident
    const overdue = service.evaluateOverdueRunningExecutions(
      new Date('2026-01-01T00:07:01.000Z')
    );
    assert.equal(overdue.markedDelayedCount, 1);
    assert.equal(overdue.executions[0].status, 'DELAYED');
    assert.equal(overdue.executions[0].isDelayed, true);
    assert.equal(overdue.delayIncidents[0].severity, 'DEGRADED');
    assert.equal(overdue.delayIncidents[0].failureCount, 2);

    // A 3rd delay within 10 minutes must STILL remain DEGRADED (not CRITICAL)
    const thirdDelay = service.recordAndEvaluateExecution({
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

test('groups incidents by platform+workflow+category and escalates to CRITICAL only within 10-minute window', () => {
  const { db, service } = createTestService();

  try {
    // 1st failure -> DEGRADED
    const f1 = service.recordAndEvaluateExecution({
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
    const zap = service.recordAndEvaluateExecution({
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
    const f2 = service.recordAndEvaluateExecution({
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
    const f3Outside = service.recordAndEvaluateExecution({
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
    const f4Boundary = service.recordAndEvaluateExecution({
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
    const delayNamedFailure = service.recordAndEvaluateExecution({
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

test('resolves only matching incident category on recovery and supports manual resolution', () => {
  const { db, service } = createTestService();

  try {
    const fTimeout = service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-f1',
      status: 'FAILED',
      startedAt: '2026-01-01T00:00:00.000Z',
      errorMessage: 'Connection timed out',
    });
    const fAuth = service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-rec',
      workflowName: 'Recovery Flow',
      externalExecutionId: 'rec-f2',
      status: 'FAILED',
      startedAt: '2026-01-01T00:01:00.000Z',
      errorMessage: 'HTTP 401 unauthorized',
    });
    const slowSuccess = service.recordAndEvaluateExecution({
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
    const recoverTimeout = service.recordAndEvaluateExecution({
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

    const authAfter = service.getIncidentById(fAuth.failureIncident!.id);
    const delayAfter = service.getIncidentById(slowSuccess.delayIncident!.id);
    assert.equal(authAfter?.status, 'OPEN');
    assert.equal(delayAfter?.status, 'OPEN');

    // Manual acknowledge and manual resolution on remaining auth incident
    const acked = service.acknowledgeIncident(
      authAfter!.id,
      new Date('2026-01-01T00:04:00.000Z')
    );
    assert.equal(acked.status, 'ACKNOWLEDGED');
    assert.equal(acked.acknowledgedAt, '2026-01-01T00:04:00.000Z');

    const manuallyResolved = service.resolveIncidentManually(
      authAfter!.id,
      'MANUAL_ROTATED_CREDENTIALS',
      new Date('2026-01-01T00:05:00.000Z')
    );
    assert.equal(manuallyResolved.status, 'RESOLVED');
    assert.equal(manuallyResolved.resolvedAt, '2026-01-01T00:05:00.000Z');
    assert.equal(manuallyResolved.resolutionMethod, 'MANUAL_ROTATED_CREDENTIALS');

    assert.throws(
      () => service.resolveIncidentManually(authAfter!.id),
      ConflictError
    );
    assert.throws(() => service.resolveIncidentManually(999999), NotFoundError);

    // Normal on-time SUCCESS now resolves the remaining DELAY incident
    const recoverDelay = service.recordAndEvaluateExecution({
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

test('calculates workflow health thresholds, latest-20 window, incident overrides, and UNKNOWN state', () => {
  const { db, service } = createTestService();

  try {
    // Unknown workflow throws NotFoundError
    assert.throws(() => service.getWorkflowHealth('n8n', 'missing'), NotFoundError);

    // Seed a workflow row with 0 executions -> UNKNOWN
    db.prepare(
      "INSERT INTO workflows (source_platform, external_workflow_id, name) VALUES ('n8n', 'wf-empty', 'Empty')"
    ).run();
    const emptyHealth = service.getWorkflowHealth('n8n', 'wf-empty');
    assert.equal(emptyHealth.healthStatus, 'UNKNOWN');
    assert.equal(emptyHealth.successRate, null);
    assert.equal(emptyHealth.latestExecutionStatus, null);

    // Workflow with 15 SUCCESS + 5 FAILED (75% < 80% -> CRITICAL), then push out failures using 20-exec window
    for (let i = 1; i <= 5; i++) {
      service.recordAndEvaluateExecution({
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
    const inc = service.listIncidentsForWorkflow('n8n', 'wf-health')[0];
    service.resolveIncidentManually(inc.id, 'MANUAL');

    for (let i = 1; i <= 15; i++) {
      service.recordAndEvaluateExecution({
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
    let health = service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.evaluatedExecutions, 20);
    assert.equal(health.successRate, 75);
    assert.equal(health.healthStatus, 'CRITICAL');
    assert.equal(health.latestExecutionStatus, 'SUCCESS');

    // Add 1 more SUCCESS -> window of 20 now has 16/20 = 80% -> DEGRADED
    service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-health',
      workflowName: 'Health Flow',
      externalExecutionId: 'h-ok-16',
      status: 'SUCCESS',
      startedAt: '2026-01-01T02:01:00.000Z',
      durationMs: 1000,
    });
    health = service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 80);
    assert.equal(health.healthStatus, 'DEGRADED');

    // Add 3 more SUCCESS -> window of 20 now has 19/20 = 95% -> HEALTHY
    for (let i = 17; i <= 19; i++) {
      service.recordAndEvaluateExecution({
        sourcePlatform: 'n8n',
        externalWorkflowId: 'wf-health',
        workflowName: 'Health Flow',
        externalExecutionId: `h-ok-${i}`,
        status: 'SUCCESS',
        startedAt: `2026-01-01T02:${String(i).padStart(2, '0')}:00.000Z`,
        durationMs: 1000,
      });
    }
    health = service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 95);
    assert.equal(health.healthStatus, 'HEALTHY');

    // Even with >=95% historical success rate, a new active DEGRADED failure forces DEGRADED and shows latest FAILED
    const newFail = service.recordAndEvaluateExecution({
      sourcePlatform: 'n8n',
      externalWorkflowId: 'wf-health',
      workflowName: 'Health Flow',
      externalExecutionId: 'h-fail-latest',
      status: 'FAILED',
      startedAt: '2026-01-01T03:00:00.000Z',
      errorMessage: 'HTTP 429 rate limit exceeded',
    });
    health = service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.successRate, 95);
    assert.equal(health.healthStatus, 'DEGRADED');
    assert.equal(health.latestExecutionStatus, 'FAILED');
    assert.equal(health.activeDegradedIncidents, 1);

    // Acknowledge stays active DEGRADED
    service.acknowledgeIncident(newFail.failureIncident!.id);
    health = service.getWorkflowHealth('n8n', 'wf-health');
    assert.equal(health.healthStatus, 'DEGRADED');
  } finally {
    db.close();
  }
});

test('persists monitoring and incident state across database close and reopen', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrm-p2-persist-'));
  const dbPath = path.join(tempDir, 'monitor.db');

  try {
    // Session 1: create failures and escalate to CRITICAL
    const session1 = createTestService(dbPath);
    for (let i = 1; i <= 3; i++) {
      session1.service.recordAndEvaluateExecution({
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
    const session2 = createTestService(dbPath);
    const beforeHealth = session2.service.getWorkflowHealth('zapier', 'wf-persist');
    assert.equal(beforeHealth.healthStatus, 'CRITICAL');
    assert.equal(beforeHealth.activeCriticalIncidents, 1);

    const recovery = session2.service.recordAndEvaluateExecution({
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

    const afterHealth = session2.service.getWorkflowHealth('zapier', 'wf-persist');
    assert.equal(afterHealth.activeCriticalIncidents, 0);
    assert.equal(afterHealth.successRate, 25);
    assert.equal(afterHealth.healthStatus, 'CRITICAL');

    session2.db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('rolls back execution write if incident update fails mid-transaction', () => {
  const { db, service } = createTestService();

  try {
    // Inject a temporary trigger that forces an error when an incident is inserted
    db.exec(`
      CREATE TRIGGER fail_incident_insert
      BEFORE INSERT ON incidents
      BEGIN
        SELECT RAISE(ABORT, 'simulated incident failure');
      END;
    `);

    assert.throws(() =>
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

    const exec = service.getExecutionByExternalId('n8n', 'tx-exec-1');
    assert.equal(exec, null);
  } finally {
    db.close();
  }
});
