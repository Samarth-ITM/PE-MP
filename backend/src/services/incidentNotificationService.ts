import type { DatabaseSync } from 'node:sqlite';
import type {
  ExecutionRecord,
  IncidentExplanation,
  IncidentRecord,
  OverdueEvaluationResult,
  RecordExecutionResult,
  RetryStateRecord,
  WorkflowRecord,
} from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import {
  formatRecoveryMessage,
  alertButtons,
  formatTelegramAlertMessage,
  type AlertRetrySnapshot,
  type AlertTriggerReason,
} from './alertFormatter.js';
import {
  AiSummaryService,
  buildFallbackExplanation,
  type AiSummaryInput,
} from './aiSummaryService.js';
import { readStoredExplanation } from './incidentExplainer.js';
import { maskTelegramDestination, TelegramService } from './telegramService.js';

export type AlertOutcome = 'SENT' | 'FAILED' | 'SKIPPED' | 'NOT_ELIGIBLE';

export interface IncidentNotificationOutcome {
  incidentId: number;
  aiSummaryStatus: 'GENERATED' | 'FALLBACK' | 'REUSED';
  alertOutcome: AlertOutcome;
}

export interface NotificationProcessingResult {
  outcomes: IncidentNotificationOutcome[];
  /** "Fixed" messages for alerted problems that a successful run just closed. */
  recoveryNotices?: Array<{ incidentId: number; alertOutcome: AlertOutcome }>;
}

export { formatTelegramAlertMessage };

export class IncidentNotificationService {
  private readonly db: DatabaseSync;
  private readonly aiService: AiSummaryService;
  private readonly telegramService: TelegramService;
  private readonly logger: Logger;
  /** Per-incident queue: alert decisions for one incident run one at a time (see runExclusive). */
  private readonly incidentQueues = new Map<number, Promise<void>>();

  constructor(
    db: DatabaseSync,
    aiService: AiSummaryService,
    telegramService: TelegramService,
    logger: Logger
  ) {
    this.db = db;
    this.aiService = aiService;
    this.telegramService = telegramService;
    this.logger = logger;
  }

  /**
   * Enriches newly affected incidents with AI summaries (with deterministic fallback)
   * and dispatches deduplicated Telegram alerts without ever rolling back monitoring writes.
   */
  public async handleExecutionResult(
    result: RecordExecutionResult,
    now: Date = new Date()
  ): Promise<NotificationProcessingResult> {
    if (result.duplicate) {
      return { outcomes: [] };
    }

    const outcomes: IncidentNotificationOutcome[] = [];
    const targets: Array<{
      incident: IncidentRecord;
      severityEscalated: boolean;
      retriesExhausted: boolean;
    }> = [];

    if (result.failureIncident) {
      targets.push({
        incident: result.failureIncident,
        severityEscalated: result.failureSeverityEscalated,
        retriesExhausted: result.retryExhausted,
      });
    }
    if (result.delayIncident) {
      targets.push({
        incident: result.delayIncident,
        severityEscalated: false,
        retriesExhausted: false,
      });
    }

    for (const target of targets) {
      const outcome = await this.runExclusive(target.incident.id, () =>
        this.processIncident(
          target.incident,
          result.workflow,
          result.execution.externalExecutionId,
          target.severityEscalated,
          target.retriesExhausted,
          now
        )
      );
      outcomes.push(outcome);
    }

    const recoveryNotices: Array<{ incidentId: number; alertOutcome: AlertOutcome }> = [];
    for (const resolved of result.resolvedIncidents) {
      const alertOutcome = await this.runExclusive(resolved.id, () =>
        this.maybeSendRecoveryNotice(
          resolved,
          result.workflow,
          result.execution.completedAt ?? result.execution.startedAt,
          now.toISOString(),
          result.execution.externalExecutionId
        )
      );
      if (alertOutcome !== 'NOT_ELIGIBLE') {
        recoveryNotices.push({ incidentId: resolved.id, alertOutcome });
      }
    }

    return recoveryNotices.length > 0 ? { outcomes, recoveryNotices } : { outcomes };
  }

  /**
   * Tells the user a problem is fixed, but only when (a) a successful run closed it and
   * (b) they were alerted about it. Sent at most once per incident.
   */
  private async maybeSendRecoveryNotice(
    incident: IncidentRecord,
    workflow: WorkflowRecord,
    recoveredAt: string,
    nowIso: string,
    externalExecutionId: string | null = null
  ): Promise<AlertOutcome> {
    if (incident.status !== 'RESOLVED' || incident.resolutionMethod !== 'AUTOMATIC_RECOVERY') {
      return 'NOT_ELIGIBLE';
    }
    const wasAlerted = this.db
      .prepare(
        `SELECT 1 FROM alert_attempts WHERE incident_id = ? AND delivery_status = 'SENT' AND trigger_reason <> 'verified_recovery' LIMIT 1`
      )
      .get(incident.id);
    if (!wasAlerted) {
      return 'NOT_ELIGIBLE';
    }
    const dedupKey = `${incident.id}:RECOVERED`;
    const already = this.db
      .prepare(`SELECT 1 FROM alert_attempts WHERE dedup_key = ? AND delivery_status = 'SENT' LIMIT 1`)
      .get(dedupKey);
    if (already) {
      return 'SKIPPED';
    }

    const destination = this.telegramService.resolveDestination(workflow.notificationDestination);
    const recoveryCtx = {
      incident,
      workflow,
      recoveredAt,
      timeZone: this.telegramService.timeZone,
      dashboardUrl: this.telegramService.dashboardUrl,
      n8nBaseUrl: this.telegramService.n8nBaseUrl,
      externalExecutionId,
    };
    const text = formatRecoveryMessage(recoveryCtx);
    const attemptId = this.insertPendingAttempt(
      incident.id,
      workflow.id,
      maskTelegramDestination(destination),
      'verified_recovery',
      dedupKey,
      text.slice(0, 200),
      nowIso
    );
    if (!destination) {
      this.markAttemptFailed(attemptId, 'Telegram configuration missing (bot token or destination chat ID).');
      return 'FAILED';
    }
    const sendResult = await this.telegramService.sendMessage(destination, text, alertButtons(recoveryCtx));
    if (!sendResult.ok) {
      this.markAttemptFailed(attemptId, sendResult.errorMessage ?? 'Telegram notification delivery failed.');
      return 'FAILED';
    }
    try {
      this.db
        .prepare(`UPDATE alert_attempts SET delivery_status = 'SENT', delivered_at = ? WHERE id = ?`)
        .run(nowIso, attemptId);
    } catch (error) {
      this.logger.warn('Failed to record sent recovery notice', {
        incidentId: incident.id,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    return 'SENT';
  }

  /**
   * Summarizes and sends deduplicated alerts for delay incidents created by overdue evaluation.
   */
  public async handleOverdueEvaluation(
    overdue: OverdueEvaluationResult,
    now: Date = new Date()
  ): Promise<NotificationProcessingResult> {
    const outcomes: IncidentNotificationOutcome[] = [];

    // Deduplicate multiple overdue executions referencing the same delay incident in one batch,
    // retaining the latest incident snapshot so only one alert evaluation runs per incident.
    const latestByIncidentId = new Map<
      number,
      { incident: IncidentRecord; executionRef: string }
    >();
    for (let i = 0; i < overdue.delayIncidents.length; i++) {
      const incident = overdue.delayIncidents[i];
      const execution: ExecutionRecord | undefined = overdue.executions[i];
      latestByIncidentId.set(incident.id, {
        incident,
        executionRef: execution?.externalExecutionId ?? `incident-${incident.id}`,
      });
    }

    for (const { incident, executionRef } of latestByIncidentId.values()) {
      const wfRow = this.db
        .prepare('SELECT * FROM workflows WHERE id = ?')
        .get(incident.workflowId) as
        | {
            id: number;
            source_platform: 'n8n' | 'zapier';
            external_workflow_id: string;
            name: string;
            owner_name: string | null;
            notification_destination: string | null;
            retry_callback_url: string | null;
            is_active: number;
            created_at: string;
            updated_at: string;
          }
        | undefined;

      if (!wfRow) {
        continue;
      }

      const workflow: WorkflowRecord = {
        id: wfRow.id,
        sourcePlatform: wfRow.source_platform,
        externalWorkflowId: wfRow.external_workflow_id,
        name: wfRow.name,
        ownerName: wfRow.owner_name,
        notificationDestination: wfRow.notification_destination,
        retryCallbackUrl: wfRow.retry_callback_url,
        isActive: wfRow.is_active === 1,
        createdAt: wfRow.created_at,
        updatedAt: wfRow.updated_at,
      };

      const outcome = await this.runExclusive(incident.id, () =>
        this.processIncident(incident, workflow, executionRef, false, false, now)
      );
      outcomes.push(outcome);
    }

    return { outcomes };
  }

  /**
   * Triggers notification flow when a retry state reaches EXHAUSTED asynchronously in RetryWorker.
   */
  public async handleRetriesExhausted(
    incidentId: number,
    externalExecutionId: string,
    now: Date = new Date()
  ): Promise<IncidentNotificationOutcome | null> {
    const incRow = this.db
      .prepare('SELECT * FROM incidents WHERE id = ?')
      .get(incidentId) as
      | {
          id: number;
          workflow_id: number;
          incident_type: 'FAILURE' | 'DELAY';
          error_category: string;
          status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
          severity: 'DEGRADED' | 'CRITICAL' | null;
          failure_count: number;
          first_failure_at: string;
          latest_failure_at: string;
          ai_summary: string | null;
          ai_summary_status: string | null;
          ai_explanation: string | null;
          sanitized_diagnostic_error: string | null;
          failed_step: string | null;
          acknowledged_at: string | null;
          resolved_at: string | null;
          resolution_method: string | null;
          recovery_execution_id: number | null;
          last_alert_at: string | null;
          last_alert_severity: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!incRow || incRow.status === 'RESOLVED') {
      return null;
    }

    const wfRow = this.db
      .prepare('SELECT * FROM workflows WHERE id = ?')
      .get(incRow.workflow_id) as
      | {
          id: number;
          source_platform: 'n8n' | 'zapier';
          external_workflow_id: string;
          name: string;
          owner_name: string | null;
          notification_destination: string | null;
          retry_callback_url: string | null;
          is_active: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!wfRow) {
      return null;
    }

    const incident: IncidentRecord = {
      id: incRow.id,
      workflowId: incRow.workflow_id,
      incidentType: incRow.incident_type,
      errorCategory: incRow.error_category,
      status: incRow.status,
      severity: incRow.severity,
      failureCount: incRow.failure_count,
      firstFailureAt: incRow.first_failure_at,
      latestFailureAt: incRow.latest_failure_at,
      aiSummary: incRow.ai_summary,
      aiSummaryStatus: incRow.ai_summary_status,
      aiExplanation: readStoredExplanation(incRow.ai_explanation),
      sanitizedDiagnosticError: incRow.sanitized_diagnostic_error,
      failedStep: incRow.failed_step,
      acknowledgedAt: incRow.acknowledged_at,
      resolvedAt: incRow.resolved_at,
      resolutionMethod: incRow.resolution_method,
      recoveryExecutionId: incRow.recovery_execution_id,
      lastAlertAt: incRow.last_alert_at,
      lastAlertSeverity: incRow.last_alert_severity,
      createdAt: incRow.created_at,
      updatedAt: incRow.updated_at,
    };

    const workflow: WorkflowRecord = {
      id: wfRow.id,
      sourcePlatform: wfRow.source_platform,
      externalWorkflowId: wfRow.external_workflow_id,
      name: wfRow.name,
      ownerName: wfRow.owner_name,
      notificationDestination: wfRow.notification_destination,
      retryCallbackUrl: wfRow.retry_callback_url,
      isActive: wfRow.is_active === 1,
      createdAt: wfRow.created_at,
      updatedAt: wfRow.updated_at,
    };

    return this.runExclusive(incident.id, () =>
      this.processIncident(incident, workflow, externalExecutionId, false, true, now)
    );
  }

  /**
   * Runs alert work for one incident strictly one at a time. Without this, two failures that
   * arrive while the first is still waiting for Gemini both see "not alerted yet" and both send
   * a Telegram alert. Work for different incidents still runs in parallel.
   */
  private runExclusive<T>(incidentId: number, task: () => Promise<T>): Promise<T> {
    const previous = this.incidentQueues.get(incidentId) ?? Promise.resolve();
    const run = previous.then(task);
    const settled = run.then(
      () => undefined,
      () => undefined
    );
    this.incidentQueues.set(incidentId, settled);
    void settled.then(() => {
      if (this.incidentQueues.get(incidentId) === settled) {
        this.incidentQueues.delete(incidentId);
      }
    });
    return run;
  }

  private async processIncident(
    incident: IncidentRecord,
    workflow: WorkflowRecord,
    externalExecutionId: string,
    severityEscalated: boolean,
    retriesExhausted: boolean,
    now: Date
  ): Promise<IncidentNotificationOutcome> {
    const nowIso = now.toISOString();
    const freshIncident = this.reloadIncidentSnapshot(incident);

    const { explanation, summaryStatus } = await this.ensureSummary(
      freshIncident,
      workflow,
      severityEscalated,
      nowIso
    );

    const alertOutcome = await this.maybeSendAlert(
      freshIncident,
      workflow,
      explanation,
      retriesExhausted,
      nowIso,
      externalExecutionId
    );

    return {
      incidentId: freshIncident.id,
      aiSummaryStatus: summaryStatus,
      alertOutcome,
    };
  }

  private reloadIncidentSnapshot(fallback: IncidentRecord): IncidentRecord {
    const row = this.db
      .prepare(
        `SELECT ai_summary, ai_summary_status, ai_explanation, failed_step, sanitized_diagnostic_error,
                failure_count, first_failure_at, latest_failure_at,
                last_alert_at, last_alert_severity, status, severity
         FROM incidents WHERE id = ?`
      )
      .get(fallback.id) as
      | {
          ai_summary: string | null;
          ai_summary_status: string | null;
          ai_explanation: string | null;
          failed_step: string | null;
          sanitized_diagnostic_error: string | null;
          failure_count: number;
          first_failure_at: string;
          latest_failure_at: string;
          last_alert_at: string | null;
          last_alert_severity: string | null;
          status: IncidentRecord['status'];
          severity: IncidentRecord['severity'];
        }
      | undefined;

    if (!row) {
      return fallback;
    }

    return {
      ...fallback,
      aiSummary: row.ai_summary,
      aiSummaryStatus: row.ai_summary_status,
      aiExplanation: readStoredExplanation(row.ai_explanation),
      failedStep: row.failed_step,
      sanitizedDiagnosticError: row.sanitized_diagnostic_error,
      failureCount: row.failure_count,
      firstFailureAt: row.first_failure_at,
      latestFailureAt: row.latest_failure_at,
      lastAlertAt: row.last_alert_at,
      lastAlertSeverity: row.last_alert_severity,
      status: row.status,
      severity: row.severity,
    };
  }

  private async ensureSummary(
    incident: IncidentRecord,
    workflow: WorkflowRecord,
    severityEscalated: boolean,
    nowIso: string
  ): Promise<{
    explanation: IncidentExplanation;
    summaryStatus: 'GENERATED' | 'FALLBACK' | 'REUSED';
  }> {
    const summaryInput: AiSummaryInput = {
      sourcePlatform: workflow.sourcePlatform,
      workflowName: workflow.name,
      incidentType: incident.incidentType,
      errorCategory: incident.errorCategory,
      severity: incident.severity,
      failureCount: incident.failureCount,
      sanitizedDiagnosticError: incident.sanitizedDiagnosticError,
      failedStep: incident.failedStep,
      durationMs: this.latestRunDuration(incident.id),
      firstSeenAt: incident.firstFailureAt,
      lastSeenAt: incident.latestFailureAt,
      earlierClosedIncidents: this.countEarlierIncidents(incident),
      retryFact: this.describeRetryForAi(incident.id),
      recoveryVerified: incident.status === 'RESOLVED' && incident.resolutionMethod === 'AUTOMATIC_RECOVERY',
    };

    const shouldGenerate =
      incident.aiSummary === null ||
      severityEscalated ||
      (this.aiService.isConfigured() && incident.aiSummaryStatus !== 'GENERATED');

    if (!shouldGenerate && incident.aiSummary !== null) {
      return {
        explanation: this.storedExplanation(incident, summaryInput),
        summaryStatus: 'REUSED',
      };
    }

    const result = await this.aiService.summarizeIncident(summaryInput);

    // Preserve an existing GENERATED summary rather than overwriting it with FALLBACK if a refresh fails.
    if (
      result.status === 'FALLBACK' &&
      incident.aiSummary !== null &&
      incident.aiSummaryStatus === 'GENERATED'
    ) {
      return {
        explanation: this.storedExplanation(incident, summaryInput),
        summaryStatus: 'REUSED',
      };
    }

    try {
      this.db
        .prepare(
          `UPDATE incidents
           SET ai_summary = ?,
               ai_summary_status = ?,
               ai_explanation = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          result.summary,
          result.status,
          JSON.stringify(result.explanation),
          nowIso,
          incident.id
        );
    } catch (error) {
      this.logger.warn('Failed to persist AI summary on incident', {
        incidentId: incident.id,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      return {
        explanation: buildFallbackExplanation(summaryInput),
        summaryStatus: 'FALLBACK',
      };
    }

    return {
      explanation: result.explanation,
      summaryStatus: result.status,
    };
  }

  /** Returns the stored explanation, rebuilding one for rows created before explanations were stored. */
  private storedExplanation(
    incident: IncidentRecord,
    summaryInput: AiSummaryInput
  ): IncidentExplanation {
    if (incident.aiExplanation) {
      return incident.aiExplanation;
    }
    const rules = buildFallbackExplanation(summaryInput);
    if (incident.aiSummaryStatus === 'GENERATED' && incident.aiSummary) {
      return { ...rules, whatHappened: incident.aiSummary, source: 'AI', stepsSource: 'RULES' };
    }
    return rules;
  }

  private latestRunDuration(incidentId: number): number | null {
    const row = this.db
      .prepare(
        `SELECT e.duration_ms AS d FROM incident_executions ie
         JOIN executions e ON e.id = ie.execution_id
         WHERE ie.incident_id = ? ORDER BY e.started_at DESC, e.id DESC LIMIT 1`
      )
      .get(incidentId) as { d: number | null } | undefined;
    return row?.d ?? null;
  }

  private countEarlierIncidents(incident: IncidentRecord): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM incidents
         WHERE workflow_id = ? AND incident_type = ? AND error_category = ?
           AND id <> ? AND status = 'RESOLVED'
           AND first_failure_at >= strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-30 days')`
      )
      .get(
        incident.workflowId,
        incident.incidentType,
        incident.errorCategory,
        incident.id,
        incident.firstFailureAt
      ) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  private describeRetryForAi(incidentId: number): string | null {
    const retry = this.loadRetryState(incidentId);
    if (!retry) return 'none planned';
    switch (retry.status) {
      case 'SCHEDULED':
        return `scheduled (try ${retry.attemptCount + 1} of ${retry.maxAttempts})`;
      case 'PENDING':
      case 'DISPATCHED':
        return `request sent (try ${retry.attemptCount} of ${retry.maxAttempts}); outcome not yet known`;
      case 'EXHAUSTED':
        return 'all automatic retries used without success';
      case 'NON_RETRYABLE':
        return 'not retried for this kind of error';
      case 'NO_CALLBACK':
        return 'not configured for this automation';
      default:
        return retry.status.toLowerCase();
    }
  }

  private loadRetryState(incidentId: number): AlertRetrySnapshot | null {
    const row = this.db
      .prepare(
        `SELECT id, status, scheduled_retry_at, attempt_count, max_attempts
         FROM retry_states WHERE incident_id = ? ORDER BY id DESC LIMIT 1`
      )
      .get(incidentId) as
      | {
          id: number;
          status: RetryStateRecord['status'];
          scheduled_retry_at: string | null;
          attempt_count: number;
          max_attempts: number;
        }
      | undefined;
    if (!row) {
      return null;
    }
    return {
      status: row.status,
      scheduledRetryAt: row.scheduled_retry_at,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
    };
  }

  private async maybeSendAlert(
    incident: IncidentRecord,
    workflow: WorkflowRecord,
    explanation: IncidentExplanation,
    retriesExhausted: boolean,
    nowIso: string,
    externalExecutionId: string | null = null
  ): Promise<AlertOutcome> {
    const isCriticalFailure =
      incident.incidentType === 'FAILURE' && incident.severity === 'CRITICAL';
    const isDelay = incident.incidentType === 'DELAY';

    if (!isCriticalFailure && !isDelay && !retriesExhausted) {
      return 'NOT_ELIGIBLE';
    }

    const destination = this.telegramService.resolveDestination(workflow.notificationDestination);
    const maskedDest = maskTelegramDestination(destination);

    // Suppress duplicate alerts for active incidents unless severity escalated.
    const alreadyAlerted = incident.lastAlertAt !== null;
    const isEscalationFromLower =
      isCriticalFailure && alreadyAlerted && incident.lastAlertSeverity !== 'CRITICAL';

    if (alreadyAlerted && !isEscalationFromLower) {
      const dedupKey = `${incident.id}:${incident.incidentType}:${incident.severity ?? 'NONE'}:suppressed`;
      this.recordSkippedAttempt(incident.id, workflow.id, maskedDest, dedupKey, nowIso);
      return 'SKIPPED';
    }

    const triggerReason: AlertTriggerReason = isDelay
      ? 'delay_threshold_exceeded'
      : isEscalationFromLower
        ? 'severity_escalation'
        : isCriticalFailure
          ? 'critical_incident'
          : 'retries_exhausted';
    const dedupKey = `${incident.id}:${incident.incidentType}:${incident.severity ?? 'NONE'}:${triggerReason}`;

    const alertCtx = {
      incident,
      workflow,
      explanation,
      retryState: this.loadRetryState(incident.id),
      triggerReason,
      timeZone: this.telegramService.timeZone,
      dashboardUrl: this.telegramService.dashboardUrl,
      n8nBaseUrl: this.telegramService.n8nBaseUrl,
      externalExecutionId,
    };
    const messageText = formatTelegramAlertMessage(alertCtx);
    const preview = messageText.slice(0, 200);

    const attemptId = this.insertPendingAttempt(
      incident.id,
      workflow.id,
      maskedDest,
      triggerReason,
      dedupKey,
      preview,
      nowIso
    );

    if (!destination) {
      const msg = 'Telegram configuration missing (bot token or destination chat ID).';
      this.markAttemptFailed(attemptId, msg);
      return 'FAILED';
    }

    const sendResult = await this.telegramService.sendMessage(destination, messageText, alertButtons(alertCtx));
    if (sendResult.ok) {
      this.markAttemptSent(attemptId, incident.id, incident.severity, nowIso);
      return 'SENT';
    }

    this.markAttemptFailed(
      attemptId,
      sendResult.errorMessage ?? 'Telegram notification delivery failed.'
    );
    return 'FAILED';
  }

  private insertPendingAttempt(
    incidentId: number,
    workflowId: number,
    maskedDestination: string,
    triggerReason: string,
    dedupKey: string,
    sanitizedPreview: string,
    nowIso: string
  ): number {
    const res = this.db
      .prepare(
        `INSERT INTO alert_attempts (
          incident_id, workflow_id, channel, destination,
          trigger_reason, delivery_status, dedup_key,
          sanitized_payload_preview, attempted_at, created_at
        ) VALUES (?, ?, 'telegram', ?, ?, 'PENDING', ?, ?, ?, ?)`
      )
      .run(
        incidentId,
        workflowId,
        maskedDestination,
        triggerReason,
        dedupKey,
        sanitizedPreview,
        nowIso,
        nowIso
      );
    return Number(res.lastInsertRowid);
  }

  private recordSkippedAttempt(
    incidentId: number,
    workflowId: number,
    maskedDestination: string,
    dedupKey: string,
    nowIso: string
  ): void {
    try {
      this.db
        .prepare(
          `INSERT INTO alert_attempts (
            incident_id, workflow_id, channel, destination,
            trigger_reason, delivery_status, dedup_key,
            attempted_at, created_at
          ) VALUES (?, ?, 'telegram', ?, 'duplicate_suppressed', 'SKIPPED', ?, ?, ?)`
        )
        .run(incidentId, workflowId, maskedDestination, dedupKey, nowIso, nowIso);
    } catch (error) {
      this.logger.warn('Failed to record skipped alert attempt', {
        incidentId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private markAttemptSent(
    attemptId: number,
    incidentId: number,
    severity: string | null,
    nowIso: string
  ): void {
    try {
      this.db
        .prepare(
          `UPDATE alert_attempts
           SET delivery_status = 'SENT',
               delivered_at = ?
           WHERE id = ?`
        )
        .run(nowIso, attemptId);

      this.db
        .prepare(
          `UPDATE incidents
           SET last_alert_at = ?,
               last_alert_severity = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(nowIso, severity, nowIso, incidentId);
    } catch (error) {
      this.logger.warn('Failed to record sent alert status', {
        incidentId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private markAttemptFailed(attemptId: number, errorMessage: string): void {
    try {
      this.db
        .prepare(
          `UPDATE alert_attempts
           SET delivery_status = 'FAILED',
               sanitized_error_message = ?
           WHERE id = ?`
        )
        .run(sanitizeDiagnosticText(errorMessage), attemptId);
    } catch (error) {
      this.logger.warn('Failed to record failed alert attempt', {
        attemptId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}
