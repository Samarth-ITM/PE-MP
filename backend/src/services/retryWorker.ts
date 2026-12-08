import type { DatabaseSync } from 'node:sqlite';
import type { RetryConfig } from '../config/env.js';
import type { SourcePlatform } from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import {
  assertSafeResolvedCallbackHost,
  postSafeJsonCallback,
  type DnsLookupFn,
} from '../utils/urlSecurity.js';
import type { FetchLike } from './aiSummaryService.js';
import type { IncidentNotificationService } from './incidentNotificationService.js';
import { resolveConfiguredCallbackUrl } from './retryPolicy.js';

export interface RetryWorkerOptions {
  db: DatabaseSync;
  retryConfig: RetryConfig;
  logger: Logger;
  notificationService?: IncidentNotificationService;
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookupFn;
}

export interface RetryBatchResult {
  claimedCount: number;
  reclaimedCount: number;
  dispatchedCount: number;
  failedCount: number;
  noCallbackCount: number;
}

interface DueRetryRow {
  id: number;
  original_execution_id: number;
  workflow_id: number;
  incident_id: number | null;
  attempt_count: number;
  max_attempts: number;
  scheduled_retry_at: string;
  source_platform: SourcePlatform;
  external_workflow_id: string;
  original_external_execution_id: string;
  error_category: string | null;
}

interface ExpiredClaimRow {
  id: number;
  original_execution_id: number;
  workflow_id: number;
  incident_id: number | null;
  attempt_count: number;
  max_attempts: number;
  claim_expires_at: string;
  source_platform: SourcePlatform;
  external_workflow_id: string;
  original_external_execution_id: string;
  error_category: string | null;
  attempt_id: number;
  idempotency_key: string | null;
}

interface ClaimedRetry {
  retryStateId: number;
  attemptId: number;
  attemptNumber: number;
  maxAttempts: number;
  idempotencyKey: string;
  reclaimed: boolean;
  workflowId: number;
  incidentId: number | null;
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
  originalExternalExecutionId: string;
  errorCategory: string | null;
}

function buildRetryIdempotencyKey(
  sourcePlatform: SourcePlatform,
  externalWorkflowId: string,
  originalExternalExecutionId: string,
  attemptNumber: number
): string {
  return `wrm-retry:${sourcePlatform}:${externalWorkflowId}:${originalExternalExecutionId}:attempt-${attemptNumber}`;
}

/**
 * Persistent worker that claims due retries with a lease and dispatches callbacks outside DB locks.
 */
export class RetryWorker {
  private readonly db: DatabaseSync;
  private readonly retryConfig: RetryConfig;
  private readonly logger: Logger;
  private readonly notificationService?: IncidentNotificationService;
  private readonly fetchImpl?: FetchLike;
  private readonly dnsLookup?: DnsLookupFn;

  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<RetryBatchResult> | null = null;

  constructor(options: RetryWorkerOptions) {
    this.db = options.db;
    this.retryConfig = options.retryConfig;
    this.logger = options.logger;
    this.notificationService = options.notificationService;
    this.fetchImpl = options.fetchImpl;
    this.dnsLookup = options.dnsLookup;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  /**
   * Starts periodic polling for due scheduled retries. Idempotent.
   */
  public start(): void {
    if (this.timer !== null) {
      return;
    }

    this.timer = setInterval(() => {
      void this.processDueRetries().catch((error) => {
        this.logger.error('Retry worker tick failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }, this.retryConfig.pollIntervalMs);
    this.timer.unref();
  }

  /**
   * Stops polling and waits for any active dispatch batch to finish before returning.
   */
  public async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight !== null) {
      await this.inFlight;
    }
  }

  /**
   * Atomically claims due retries (and reclaims expired leases) and dispatches callbacks outside DB locks.
   */
  public async processDueRetries(referenceTime: Date = new Date()): Promise<RetryBatchResult> {
    if (this.inFlight !== null) {
      return {
        claimedCount: 0,
        reclaimedCount: 0,
        dispatchedCount: 0,
        failedCount: 0,
        noCallbackCount: 0,
      };
    }

    const task = this.runBatch(referenceTime).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  private async runBatch(referenceTime: Date): Promise<RetryBatchResult> {
    const claimed = this.claimDueAndExpiredRetries(referenceTime);
    let dispatchedCount = 0;
    let failedCount = 0;
    let noCallbackCount = 0;
    let reclaimedCount = 0;

    for (const item of claimed) {
      if (item.reclaimed) {
        reclaimedCount++;
      }
      const outcome = await this.dispatchClaimedRetry(item, referenceTime);
      if (outcome === 'DISPATCHED') {
        dispatchedCount++;
      } else if (outcome === 'NO_CALLBACK') {
        noCallbackCount++;
      } else {
        failedCount++;
      }
    }

    return {
      claimedCount: claimed.length,
      reclaimedCount,
      dispatchedCount,
      failedCount,
      noCallbackCount,
    };
  }

  private claimDueAndExpiredRetries(referenceTime: Date): ClaimedRetry[] {
    const refMs = referenceTime.getTime();
    const refIso = referenceTime.toISOString();
    const leaseExpiresAt = new Date(refMs + this.retryConfig.claimLeaseMs).toISOString();
    const claimed: ClaimedRetry[] = [];

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      // 1. Reclaim crashed/expired PENDING attempts without incrementing attempt_count.
      const expiredRows = this.db
        .prepare(
          `SELECT rs.id, rs.original_execution_id, rs.workflow_id, rs.incident_id,
                  rs.attempt_count, rs.max_attempts, rs.claim_expires_at,
                  w.source_platform, w.external_workflow_id,
                  e.external_execution_id AS original_external_execution_id,
                  e.error_category,
                  ra.id AS attempt_id, ra.idempotency_key
           FROM retry_states rs
           JOIN workflows w ON w.id = rs.workflow_id
           JOIN executions e ON e.id = rs.original_execution_id
           JOIN retry_attempts ra ON ra.retry_state_id = rs.id AND ra.attempt_number = rs.attempt_count
           WHERE rs.status = 'DISPATCHED'
             AND rs.claim_expires_at IS NOT NULL
             AND ra.status = 'PENDING'
           ORDER BY rs.claim_expires_at ASC, rs.id ASC`
        )
        .all() as unknown as ExpiredClaimRow[];

      for (const row of expiredRows) {
        if (Date.parse(row.claim_expires_at) > refMs) {
          continue;
        }

        const renewRes = this.db
          .prepare(
            `UPDATE retry_states
             SET claim_expires_at = ?,
                 last_attempt_at = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'DISPATCHED' AND claim_expires_at = ?`
          )
          .run(leaseExpiresAt, refIso, refIso, row.id, row.claim_expires_at);

        if (renewRes.changes !== 1) {
          continue;
        }

        const idempotencyKey =
          row.idempotency_key ??
          buildRetryIdempotencyKey(
            row.source_platform,
            row.external_workflow_id,
            row.original_external_execution_id,
            row.attempt_count
          );

        this.db
          .prepare(
            `UPDATE retry_attempts
             SET dispatched_at = ?,
                 idempotency_key = COALESCE(idempotency_key, ?)
             WHERE id = ? AND status = 'PENDING'`
          )
          .run(refIso, idempotencyKey, row.attempt_id);

        claimed.push({
          retryStateId: row.id,
          attemptId: row.attempt_id,
          attemptNumber: row.attempt_count,
          maxAttempts: row.max_attempts,
          idempotencyKey,
          reclaimed: true,
          workflowId: row.workflow_id,
          incidentId: row.incident_id,
          sourcePlatform: row.source_platform,
          externalWorkflowId: row.external_workflow_id,
          originalExternalExecutionId: row.original_external_execution_id,
          errorCategory: row.error_category,
        });
      }

      // 2. Claim newly due SCHEDULED retries.
      const candidateRows = this.db
        .prepare(
          `SELECT rs.id, rs.original_execution_id, rs.workflow_id, rs.incident_id,
                  rs.attempt_count, rs.max_attempts, rs.scheduled_retry_at,
                  w.source_platform, w.external_workflow_id,
                  e.external_execution_id AS original_external_execution_id,
                  e.error_category
           FROM retry_states rs
           JOIN workflows w ON w.id = rs.workflow_id
           JOIN executions e ON e.id = rs.original_execution_id
           WHERE rs.status = 'SCHEDULED'
             AND rs.scheduled_retry_at IS NOT NULL
           ORDER BY rs.scheduled_retry_at ASC, rs.id ASC`
        )
        .all() as unknown as DueRetryRow[];

      for (const row of candidateRows) {
        if (Date.parse(row.scheduled_retry_at) > refMs) {
          continue;
        }

        if (row.attempt_count >= row.max_attempts) {
          this.db
            .prepare(
              `UPDATE retry_states
               SET status = 'EXHAUSTED',
                   scheduled_retry_at = NULL,
                   claim_expires_at = NULL,
                   last_decision_reason = 'Maximum retry attempts reached.',
                   updated_at = ?
               WHERE id = ? AND status = 'SCHEDULED'`
            )
            .run(refIso, row.id);
          continue;
        }

        const nextAttemptNumber = row.attempt_count + 1;
        const updateRes = this.db
          .prepare(
            `UPDATE retry_states
             SET status = 'DISPATCHED',
                 attempt_count = ?,
                 last_attempt_at = ?,
                 scheduled_retry_at = NULL,
                 claim_expires_at = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'SCHEDULED' AND attempt_count = ?`
          )
          .run(nextAttemptNumber, refIso, leaseExpiresAt, refIso, row.id, row.attempt_count);

        if (updateRes.changes !== 1) {
          continue;
        }

        const idempotencyKey = buildRetryIdempotencyKey(
          row.source_platform,
          row.external_workflow_id,
          row.original_external_execution_id,
          nextAttemptNumber
        );

        const attemptRes = this.db
          .prepare(
            `INSERT INTO retry_attempts (
              retry_state_id, attempt_number, status, idempotency_key, dispatched_at, created_at
            ) VALUES (?, ?, 'PENDING', ?, ?, ?)`
          )
          .run(row.id, nextAttemptNumber, idempotencyKey, refIso, refIso);

        claimed.push({
          retryStateId: row.id,
          attemptId: Number(attemptRes.lastInsertRowid),
          attemptNumber: nextAttemptNumber,
          maxAttempts: row.max_attempts,
          idempotencyKey,
          reclaimed: false,
          workflowId: row.workflow_id,
          incidentId: row.incident_id,
          sourcePlatform: row.source_platform,
          externalWorkflowId: row.external_workflow_id,
          originalExternalExecutionId: row.original_external_execution_id,
          errorCategory: row.error_category,
        });
      }

      this.db.exec('COMMIT;');
      return claimed;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  private async dispatchClaimedRetry(
    item: ClaimedRetry,
    referenceTime: Date
  ): Promise<'DISPATCHED' | 'FAILED' | 'NO_CALLBACK'> {
    const completedIso = new Date().toISOString();
    const callbackUrl = resolveConfiguredCallbackUrl(
      this.retryConfig,
      item.sourcePlatform,
      item.externalWorkflowId
    );

    if (!callbackUrl) {
      const reason = 'No valid retry callback configured.';
      this.db
        .prepare(
          `UPDATE retry_attempts
           SET status = 'NO_CALLBACK',
               sanitized_error_message = ?,
               completed_at = ?
           WHERE id = ?`
        )
        .run(reason, completedIso, item.attemptId);

      this.db
        .prepare(
          `UPDATE retry_states
           SET status = 'NO_CALLBACK',
               scheduled_retry_at = NULL,
               claim_expires_at = NULL,
               last_decision_reason = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(reason, completedIso, item.retryStateId);

      this.logger.warn('Retry skipped because no valid callback is configured', {
        sourcePlatform: item.sourcePlatform,
        externalWorkflowId: item.externalWorkflowId,
        attemptNumber: item.attemptNumber,
      });
      return 'NO_CALLBACK';
    }

    let statusCode: number | null = null;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Idempotency-Key': item.idempotencyKey,
      };
      if (this.retryConfig.callbackSecret) {
        headers['x-retry-secret'] = this.retryConfig.callbackSecret;
      }

      const payload = JSON.stringify({
        sourcePlatform: item.sourcePlatform,
        workflowId: item.externalWorkflowId,
        originalExecutionId: item.originalExternalExecutionId,
        retryAttemptNumber: item.attemptNumber,
        maxAttempts: item.maxAttempts,
        idempotencyKey: item.idempotencyKey,
        incidentId: item.incidentId,
        errorCategory: item.errorCategory,
      });

      if (this.fetchImpl) {
        if (this.dnsLookup) {
          await assertSafeResolvedCallbackHost(
            callbackUrl,
            { allowLocalhostHttp: this.retryConfig.allowLocalhostCallbacks },
            this.dnsLookup
          );
        }

        const response = await this.fetchImpl(callbackUrl, {
          method: 'POST',
          headers,
          body: payload,
          redirect: 'manual',
          signal: AbortSignal.timeout(this.retryConfig.callbackTimeoutMs),
        });

        statusCode = response.status;
        if (
          response.type === 'opaqueredirect' ||
          (statusCode >= 300 && statusCode < 400)
        ) {
          throw new Error(`Callback attempted disallowed redirect (HTTP ${statusCode}).`);
        }
        if (statusCode < 200 || statusCode >= 300) {
          throw new Error(`Callback returned HTTP ${statusCode}`);
        }
      } else {
        const response = await postSafeJsonCallback({
          url: callbackUrl,
          headers,
          body: payload,
          timeoutMs: this.retryConfig.callbackTimeoutMs,
          allowLocalhostHttp: this.retryConfig.allowLocalhostCallbacks,
          dnsLookup: this.dnsLookup,
        });
        statusCode = response.status;
        if (statusCode < 200 || statusCode >= 300) {
          throw new Error(`Callback returned HTTP ${statusCode}`);
        }
      }

      this.db
        .prepare(
          `UPDATE retry_attempts
           SET status = 'DISPATCHED',
               callback_status_code = ?,
               completed_at = ?
           WHERE id = ?`
        )
        .run(statusCode, completedIso, item.attemptId);

      this.db
        .prepare(
          `UPDATE retry_states
           SET claim_expires_at = NULL,
               last_decision_reason = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          `Retry attempt #${item.attemptNumber} callback dispatched.`,
          completedIso,
          item.retryStateId
        );

      this.logger.info('Retry callback dispatched', {
        sourcePlatform: item.sourcePlatform,
        externalWorkflowId: item.externalWorkflowId,
        originalExecutionId: item.originalExternalExecutionId,
        attemptNumber: item.attemptNumber,
        reclaimed: item.reclaimed,
      });
      return 'DISPATCHED';
    } catch (error) {
      const reason = sanitizeDiagnosticText(
        error instanceof Error ? `${error.name}: ${error.message}` : 'Retry callback failed'
      );

      this.db
        .prepare(
          `UPDATE retry_attempts
           SET status = 'FAILED',
               callback_status_code = ?,
               sanitized_error_message = ?,
               completed_at = ?
           WHERE id = ?`
        )
        .run(statusCode, reason, completedIso, item.attemptId);

      if (item.attemptNumber < item.maxAttempts) {
        const delayMs =
          item.attemptNumber === 1
            ? this.retryConfig.secondDelayMs
            : this.retryConfig.firstDelayMs;
        const nextScheduledAt = new Date(referenceTime.getTime() + delayMs).toISOString();

        this.db
          .prepare(
            `UPDATE retry_states
             SET status = 'SCHEDULED',
                 scheduled_retry_at = ?,
                 claim_expires_at = NULL,
                 last_decision_reason = ?,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            nextScheduledAt,
            `Retry attempt #${item.attemptNumber} callback failed; next retry scheduled.`,
            completedIso,
            item.retryStateId
          );
      } else {
        this.db
          .prepare(
            `UPDATE retry_states
             SET status = 'EXHAUSTED',
                 scheduled_retry_at = NULL,
                 claim_expires_at = NULL,
                 last_decision_reason = ?,
                 updated_at = ?
             WHERE id = ?`
          )
          .run(
            `Maximum retry attempts (${item.maxAttempts}) exhausted after callback failure.`,
            completedIso,
            item.retryStateId
          );

        if (this.notificationService && item.incidentId !== null) {
          await this.notificationService.handleRetriesExhausted(
            item.incidentId,
            item.originalExternalExecutionId
          );
        }
      }

      this.logger.warn('Retry callback failed', {
        sourcePlatform: item.sourcePlatform,
        externalWorkflowId: item.externalWorkflowId,
        attemptNumber: item.attemptNumber,
        statusCode,
      });
      return 'FAILED';
    }
  }
}
