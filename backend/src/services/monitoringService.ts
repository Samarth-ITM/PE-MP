import type { Db } from '../db/db.js';
import { loadConfig, type MonitoringRulesConfig, type RetryConfig } from '../config/env.js';
import { BadRequestError, ConflictError, NotFoundError } from '../errors/httpErrors.js';
import type {
  AlertAttemptView,
  ExecutionHistoryItem,
  ExecutionRecord,
  ExecutionStatus,
  IncidentDetailsView,
  IncidentListItem,
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  IncidentType,
  OverdueEvaluationResult,
  RecordExecutionInput,
  RecordExecutionResult,
  RetryAttemptRecord,
  RetryAttemptStatus,
  RetryStateRecord,
  RetryStateStatus,
  SourcePlatform,
  WorkflowHealthStatus,
  WorkflowHealthSummary,
  WorkflowOverviewItem,
  WorkflowRecord,
} from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';
import { normalizeErrorCategory, sanitizeDiagnosticText } from '../utils/sanitizer.js';
import { isRetryableErrorCategory, resolveConfiguredCallbackUrl } from './retryPolicy.js';
import { maskTelegramDestination } from './telegramService.js';
import { readStoredExplanation } from './incidentExplainer.js';

const VALID_PLATFORMS: ReadonlySet<string> = new Set(['n8n', 'zapier']);
const VALID_STATUSES: ReadonlySet<string> = new Set(['SUCCESS', 'FAILED', 'RUNNING', 'DELAYED']);
const DELAY_ERROR_CATEGORY = 'execution_delay';

interface WorkflowRow {
  id: number;
  source_platform: SourcePlatform;
  external_workflow_id: string;
  name: string;
  owner_name: string | null;
  notification_destination: string | null;
  retry_callback_url: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface ExecutionRow {
  id: number;
  workflow_id: number;
  source_platform: SourcePlatform;
  external_execution_id: string;
  status: ExecutionStatus;
  is_delayed: number;
  started_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  received_at: string;
  sanitized_error_message: string | null;
  error_category: string | null;
  failed_step: string | null;
  is_retry: number;
  parent_execution_id: number | null;
  retry_attempt_number: number;
  created_at: string;
  updated_at: string;
}

interface IncidentRow {
  id: number;
  workflow_id: number;
  incident_type: IncidentType;
  error_category: string;
  status: IncidentStatus;
  severity: IncidentSeverity | null;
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

interface RetryStateRow {
  id: number;
  original_execution_id: number;
  workflow_id: number;
  incident_id: number | null;
  latest_execution_id: number | null;
  is_retryable: number;
  attempt_count: number;
  max_attempts: number;
  status: RetryStateStatus;
  scheduled_retry_at: string | null;
  claim_expires_at: string | null;
  last_attempt_at: string | null;
  last_decision_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface RetryAttemptRow {
  id: number;
  retry_state_id: number;
  attempt_number: number;
  status: RetryAttemptStatus;
  idempotency_key: string | null;
  callback_status_code: number | null;
  sanitized_error_message: string | null;
  dispatched_at: string;
  completed_at: string | null;
  created_at: string;
}

function mapWorkflowRow(row: WorkflowRow): WorkflowRecord {
  return {
    id: row.id,
    sourcePlatform: row.source_platform,
    externalWorkflowId: row.external_workflow_id,
    name: row.name,
    ownerName: row.owner_name,
    notificationDestination: row.notification_destination,
    retryCallbackUrl: row.retry_callback_url,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapExecutionRow(row: ExecutionRow): ExecutionRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    sourcePlatform: row.source_platform,
    externalExecutionId: row.external_execution_id,
    status: row.status,
    isDelayed: row.is_delayed === 1,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    durationMs: row.duration_ms,
    receivedAt: row.received_at,
    sanitizedErrorMessage: row.sanitized_error_message,
    errorCategory: row.error_category,
    failedStep: row.failed_step ?? null,
    isRetry: row.is_retry === 1,
    parentExecutionId: row.parent_execution_id,
    retryAttemptNumber: row.retry_attempt_number,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapIncidentRow(row: IncidentRow): IncidentRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    incidentType: row.incident_type,
    errorCategory: row.error_category,
    status: row.status,
    severity: row.severity,
    failureCount: row.failure_count,
    firstFailureAt: row.first_failure_at,
    latestFailureAt: row.latest_failure_at,
    aiSummary: row.ai_summary,
    aiSummaryStatus: row.ai_summary_status,
    aiExplanation: readStoredExplanation(row.ai_explanation ?? null),
    sanitizedDiagnosticError: row.sanitized_diagnostic_error,
    failedStep: row.failed_step ?? null,
    acknowledgedAt: row.acknowledged_at,
    resolvedAt: row.resolved_at,
    resolutionMethod: row.resolution_method,
    recoveryExecutionId: row.recovery_execution_id,
    lastAlertAt: row.last_alert_at,
    lastAlertSeverity: row.last_alert_severity,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRetryStateRow(row: RetryStateRow): RetryStateRecord {
  return {
    id: row.id,
    originalExecutionId: row.original_execution_id,
    workflowId: row.workflow_id,
    incidentId: row.incident_id,
    latestExecutionId: row.latest_execution_id,
    isRetryable: row.is_retryable === 1,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    status: row.status,
    scheduledRetryAt: row.scheduled_retry_at,
    claimExpiresAt: row.claim_expires_at,
    lastAttemptAt: row.last_attempt_at,
    lastDecisionReason: row.last_decision_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRetryAttemptRow(row: RetryAttemptRow): RetryAttemptRecord {
  return {
    id: row.id,
    retryStateId: row.retry_state_id,
    attemptNumber: row.attempt_number,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    callbackStatusCode: row.callback_status_code,
    sanitizedErrorMessage: row.sanitized_error_message,
    dispatchedAt: row.dispatched_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BadRequestError(`Field "${fieldName}" must be a non-empty string.`);
  }
  return value.trim();
}

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function parseIsoTimestamp(value: unknown, fieldName: string): string {
  const raw = requireNonEmptyString(value, fieldName);
  if (!ISO_TIMESTAMP_PATTERN.test(raw)) {
    throw new BadRequestError(`Field "${fieldName}" must be a valid ISO-8601 timestamp.`);
  }
  const normalized = raw.includes(' ') ? raw.replace(' ', 'T') : raw;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) {
    throw new BadRequestError(`Field "${fieldName}" must be a valid ISO-8601 timestamp.`);
  }
  return new Date(ms).toISOString();
}

function sanitizeOptionalString(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestError('Optional text field must be a string.');
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? sanitizeDiagnosticText(trimmed) : null;
}

interface NormalizedExecutionInput {
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
  workflowName: string;
  externalExecutionId: string;
  status: ExecutionStatus;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  sanitizedErrorMessage: string | null;
  errorCategory: string | null;
  failedStep: string | null;
  ownerName: string | null;
  notificationDestination: string | null;
  isRetry: boolean;
  parentExecutionId: number | null;
  originalExecutionId: string | null;
  retryAttemptNumber: number;
}

export class MonitoringService {
  private readonly db: Db;
  private readonly config: MonitoringRulesConfig;
  private readonly logger: Logger;
  private readonly retryConfig: RetryConfig;

  constructor(
    db: Db,
    config: MonitoringRulesConfig,
    logger: Logger,
    retryConfig?: RetryConfig
  ) {
    this.db = db;
    this.config = config;
    this.logger = logger;
    this.retryConfig = retryConfig ?? loadConfig({}).retry;
  }

  /**
   * Validates, persists, and deterministically evaluates an incoming workflow execution.
   */
  public async recordAndEvaluateExecution(
    rawInput: RecordExecutionInput,
    now: Date = new Date()
  ): Promise<RecordExecutionResult> {
    const input = this.validateExecutionInput(rawInput);
    const nowIso = now.toISOString();

    return this.inTransaction(async () => {
      const existingRow = (await this.db.get(`SELECT * FROM executions WHERE source_platform = ? AND external_execution_id = ?`, [input.sourcePlatform, input.externalExecutionId])) as ExecutionRow | undefined;

      if (existingRow) {
        const existingWorkflowRow = await this.getWorkflowRowById(existingRow.workflow_id);

        const isNonTerminalToTerminal =
          (existingRow.status === 'RUNNING' || existingRow.status === 'DELAYED') &&
          (input.status === 'SUCCESS' || input.status === 'FAILED') &&
          existingWorkflowRow.external_workflow_id === input.externalWorkflowId &&
          existingRow.started_at === input.startedAt;

        if (!isNonTerminalToTerminal) {
          this.assertNonConflictingDuplicate(existingRow, existingWorkflowRow, input);
          return {
            duplicate: true,
            workflow: mapWorkflowRow(existingWorkflowRow),
            execution: mapExecutionRow(existingRow),
            failureIncident: null,
            failureSeverityEscalated: false,
            delayIncident: null,
            resolvedIncidents: [],
            retryState: null,
            retryExhausted: false,
          };
        }

        const workflow = await this.upsertWorkflow(input, nowIso);
        const resolvedParentId = await this.resolveRootParentExecutionId(workflow.id, input);
        const isDelayed =
          existingRow.is_delayed === 1 || this.isDurationDelayed(input.durationMs);

        (await this.db.run(`UPDATE executions
             SET status = ?,
                 is_delayed = ?,
                 completed_at = ?,
                 duration_ms = ?,
                 sanitized_error_message = ?,
                 error_category = ?,
                 failed_step = ?,
                 is_retry = ?,
                 parent_execution_id = COALESCE(?, parent_execution_id),
                 retry_attempt_number = ?,
                 updated_at = ?
             WHERE id = ?`, [input.status,
            isDelayed ? 1 : 0,
            input.completedAt,
            input.durationMs,
            input.sanitizedErrorMessage,
            input.errorCategory,
            input.failedStep,
            input.isRetry || resolvedParentId !== null ? 1 : 0,
            resolvedParentId,
            input.retryAttemptNumber,
            nowIso,
            existingRow.id]));

        const updatedExecRow = await this.getExecutionRowById(existingRow.id);
        const execution = mapExecutionRow(updatedExecRow);

        const evaluation = await this.applyMonitoringRules(
          workflow.id,
          execution,
          input.errorCategory,
          nowIso
        );
        const retryEvaluation = await this.evaluateRetryState(
          workflow,
          execution,
          evaluation.failureIncident,
          evaluation.resolvedIncidents,
          now
        );

        return {
          duplicate: false,
          workflow,
          execution,
          ...evaluation,
          ...retryEvaluation,
        };
      }

      const workflow = await this.upsertWorkflow(input, nowIso);
      const resolvedParentId = await this.resolveRootParentExecutionId(workflow.id, input);
      const isDelayed =
        input.status === 'DELAYED' || this.isDurationDelayed(input.durationMs);

      const insertResult = (await this.db.run(`INSERT INTO executions (
            workflow_id, source_platform, external_execution_id, status, is_delayed,
            started_at, completed_at, duration_ms, received_at,
            sanitized_error_message, error_category, failed_step, is_retry,
            parent_execution_id, retry_attempt_number, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [workflow.id,
          input.sourcePlatform,
          input.externalExecutionId,
          input.status,
          isDelayed ? 1 : 0,
          input.startedAt,
          input.completedAt,
          input.durationMs,
          nowIso,
          input.sanitizedErrorMessage,
          input.errorCategory,
          input.failedStep,
          input.isRetry || resolvedParentId !== null ? 1 : 0,
          resolvedParentId,
          input.retryAttemptNumber,
          nowIso,
          nowIso]));

      const execRow = await this.getExecutionRowById(Number(insertResult.lastInsertRowid));
      const execution = mapExecutionRow(execRow);

      const evaluation = await this.applyMonitoringRules(
        workflow.id,
        execution,
        input.errorCategory,
        nowIso
      );
      const retryEvaluation = await this.evaluateRetryState(
        workflow,
        execution,
        evaluation.failureIncident,
        evaluation.resolvedIncidents,
        now
      );

      return {
        duplicate: false,
        workflow,
        execution,
        ...evaluation,
        ...retryEvaluation,
      };
    });
  }

  /**
   * Deterministically detects RUNNING executions whose elapsed time exceeds the delay threshold.
   */
  public async evaluateOverdueRunningExecutions(
    referenceTime: Date = new Date()
  ): Promise<OverdueEvaluationResult> {
    const refMs = referenceTime.getTime();
    const refIso = referenceTime.toISOString();

    return this.inTransaction(async () => {
      const runningRows = (await this.db.all("SELECT * FROM executions WHERE status = 'RUNNING' ORDER BY started_at ASC, id ASC")) as unknown as ExecutionRow[];

      const updatedExecutions: ExecutionRecord[] = [];
      const delayIncidents: IncidentRecord[] = [];

      for (const row of runningRows) {
        const startedMs = Date.parse(row.started_at);
        const elapsedMs = refMs - startedMs;
        if (elapsedMs <= this.config.delayThresholdMs) {
          continue;
        }

        (await this.db.run(`UPDATE executions
             SET status = 'DELAYED',
                 is_delayed = 1,
                 updated_at = ?
             WHERE id = ?`, [refIso, row.id]));

        const updatedRow = await this.getExecutionRowById(row.id);
        const execution = mapExecutionRow(updatedRow);
        updatedExecutions.push(execution);

        const delayIncident = await this.recordDelayIncident(
          execution.workflowId,
          execution.id,
          refIso,
          refIso
        );
        delayIncidents.push(delayIncident);
      }

      return {
        evaluatedAt: refIso,
        markedDelayedCount: updatedExecutions.length,
        executions: updatedExecutions,
        delayIncidents,
      };
    });
  }

  /**
   * Transitions an OPEN incident to ACKNOWLEDGED.
   */
  public async acknowledgeIncident(incidentId: number, now: Date = new Date()): Promise<IncidentRecord> {
    const nowIso = now.toISOString();

    return this.inTransaction(async () => {
      const row = (await this.db.get('SELECT * FROM incidents WHERE id = ?', [incidentId])) as IncidentRow | undefined;

      if (!row) {
        throw new NotFoundError(`Incident ${incidentId} not found.`);
      }
      if (row.status === 'RESOLVED') {
        throw new ConflictError(`Incident ${incidentId} is already resolved.`);
      }
      if (row.status === 'ACKNOWLEDGED') {
        return mapIncidentRow(row);
      }

      (await this.db.run(`UPDATE incidents
           SET status = 'ACKNOWLEDGED',
               acknowledged_at = ?,
               updated_at = ?
           WHERE id = ?`, [nowIso, nowIso, incidentId]));

      return mapIncidentRow(await this.getIncidentRowById(incidentId));
    });
  }

  /**
   * Manually resolves an OPEN or ACKNOWLEDGED incident with timestamp and resolution method.
   */
  public async resolveIncidentManually(
    incidentId: number,
    resolutionMethod = 'MANUAL',
    now: Date = new Date()
  ): Promise<IncidentRecord> {
    const cleanMethod = sanitizeDiagnosticText(requireNonEmptyString(resolutionMethod, 'resolutionMethod'));
    const nowIso = now.toISOString();

    return this.inTransaction(async () => {
      const row = (await this.db.get('SELECT * FROM incidents WHERE id = ?', [incidentId])) as IncidentRow | undefined;

      if (!row) {
        throw new NotFoundError(`Incident ${incidentId} not found.`);
      }
      if (row.status === 'RESOLVED') {
        throw new ConflictError(`Incident ${incidentId} is already resolved.`);
      }

      (await this.db.run(`UPDATE incidents
           SET status = 'RESOLVED',
               resolved_at = ?,
               resolution_method = ?,
               updated_at = ?
           WHERE id = ?`, [nowIso, cleanMethod, nowIso, incidentId]));

      // Cancel any pending/scheduled/dispatched retries tied to a manually resolved incident.
      (await this.db.run(`UPDATE retry_states
           SET status = 'CANCELLED',
               scheduled_retry_at = NULL,
               claim_expires_at = NULL,
               last_decision_reason = 'Incident manually resolved.',
               updated_at = ?
           WHERE incident_id = ?
             AND status IN ('PENDING', 'SCHEDULED', 'DISPATCHED')`, [nowIso, incidentId]));

      return mapIncidentRow(await this.getIncidentRowById(incidentId));
    });
  }

  /**
   * Computes deterministic workflow health over the latest configured window of executions.
   */
  public async getWorkflowHealth(
    sourcePlatform: SourcePlatform,
    externalWorkflowId: string
  ): Promise<WorkflowHealthSummary> {
    if (!VALID_PLATFORMS.has(sourcePlatform)) {
      throw new BadRequestError(`Unsupported sourcePlatform "${sourcePlatform}".`);
    }
    const cleanExtId = requireNonEmptyString(externalWorkflowId, 'externalWorkflowId');

    const workflowRow = (await this.db.get('SELECT * FROM workflows WHERE source_platform = ? AND external_workflow_id = ?', [sourcePlatform, cleanExtId])) as WorkflowRow | undefined;

    if (!workflowRow) {
      throw new NotFoundError(
        `Workflow "${cleanExtId}" on platform "${sourcePlatform}" not found.`
      );
    }

    return this.getWorkflowHealthById(workflowRow.id);
  }

  public async getWorkflowHealthById(workflowId: number): Promise<WorkflowHealthSummary> {
    const workflowRow = (await this.db.get('SELECT * FROM workflows WHERE id = ?', [workflowId])) as WorkflowRow | undefined;

    if (!workflowRow) {
      throw new NotFoundError(`Workflow ${workflowId} not found.`);
    }

    const latestExec = (await this.db.get(`SELECT status, is_delayed, started_at
         FROM executions
         WHERE workflow_id = ?
         ORDER BY started_at DESC, id DESC
         LIMIT 1`, [workflowId])) as
      | { status: ExecutionStatus; is_delayed: number; started_at: string }
      | undefined;

    const terminalExecs = (await this.db.all(`SELECT status
         FROM executions
         WHERE workflow_id = ? AND status IN ('SUCCESS', 'FAILED')
         ORDER BY started_at DESC, id DESC
         LIMIT ?`, [workflowId, this.config.healthWindowSize])) as Array<{ status: ExecutionStatus }>;

    const activeSeverityRows = (await this.db.all(`SELECT severity, COUNT(*) AS count
         FROM incidents
         WHERE workflow_id = ? AND status IN ('OPEN', 'ACKNOWLEDGED')
         GROUP BY severity`, [workflowId])) as Array<{ severity: IncidentSeverity | null; count: number }>;

    let activeCriticalIncidents = 0;
    let activeDegradedIncidents = 0;
    for (const row of activeSeverityRows) {
      if (row.severity === 'CRITICAL') {
        activeCriticalIncidents += row.count;
      } else {
        activeDegradedIncidents += row.count;
      }
    }

    const evaluatedExecutions = terminalExecs.length;
    const successfulExecutions = terminalExecs.filter((e) => e.status === 'SUCCESS').length;
    const successRate =
      evaluatedExecutions > 0
        ? Math.round((successfulExecutions / evaluatedExecutions) * 10000) / 100
        : null;

    let healthStatus: WorkflowHealthStatus;
    if (!latestExec) {
      healthStatus = 'UNKNOWN';
    } else if (
      activeCriticalIncidents > 0 ||
      (successRate !== null && successRate < this.config.healthCriticalThreshold)
    ) {
      healthStatus = 'CRITICAL';
    } else if (
      activeDegradedIncidents > 0 ||
      (successRate !== null && successRate < this.config.healthDegradedThreshold)
    ) {
      healthStatus = 'DEGRADED';
    } else if (evaluatedExecutions === 0) {
      healthStatus = 'UNKNOWN';
    } else {
      healthStatus = 'HEALTHY';
    }

    return {
      workflowId: workflowRow.id,
      sourcePlatform: workflowRow.source_platform,
      externalWorkflowId: workflowRow.external_workflow_id,
      workflowName: workflowRow.name,
      healthStatus,
      successRate,
      windowSize: this.config.healthWindowSize,
      evaluatedExecutions,
      successfulExecutions,
      latestExecutionStatus: latestExec ? latestExec.status : null,
      latestExecutionDelayed: latestExec ? latestExec.is_delayed === 1 : null,
      latestExecutionAt: latestExec ? latestExec.started_at : null,
      activeCriticalIncidents,
      activeDegradedIncidents,
    };
  }

  public async getExecutionByExternalId(
    sourcePlatform: SourcePlatform,
    externalExecutionId: string
  ): Promise<ExecutionRecord | null> {
    const row = (await this.db.get('SELECT * FROM executions WHERE source_platform = ? AND external_execution_id = ?', [sourcePlatform, externalExecutionId])) as ExecutionRow | undefined;
    return row ? mapExecutionRow(row) : null;
  }

  public async getIncidentById(incidentId: number): Promise<IncidentRecord | null> {
    const row = (await this.db.get('SELECT * FROM incidents WHERE id = ?', [incidentId])) as IncidentRow | undefined;
    return row ? mapIncidentRow(row) : null;
  }

  public async listIncidentsForWorkflow(
    sourcePlatform: SourcePlatform,
    externalWorkflowId: string
  ): Promise<IncidentRecord[]> {
    const rows = (await this.db.all(`SELECT i.*
         FROM incidents i
         JOIN workflows w ON w.id = i.workflow_id
         WHERE w.source_platform = ? AND w.external_workflow_id = ?
         ORDER BY i.id ASC`, [sourcePlatform, externalWorkflowId])) as unknown as IncidentRow[];
    return rows.map(mapIncidentRow);
  }

  public async getRetryStateByOriginalExecutionId(originalExecutionId: number): Promise<RetryStateRecord | null> {
    const row = (await this.db.get('SELECT * FROM retry_states WHERE original_execution_id = ?', [originalExecutionId])) as unknown as RetryStateRow | undefined;
    return row ? mapRetryStateRow(row) : null;
  }

  public async listRetryAttempts(retryStateId: number): Promise<RetryAttemptRecord[]> {
    const rows = (await this.db.all('SELECT * FROM retry_attempts WHERE retry_state_id = ? ORDER BY attempt_number ASC', [retryStateId])) as unknown as RetryAttemptRow[];
    return rows.map(mapRetryAttemptRow);
  }

  /**
   * Lists workflows with computed health summaries (and latest execution status separately).
   */
  public async listWorkflowsWithHealth(filters?: {
    platform?: SourcePlatform;
    healthStatus?: WorkflowHealthStatus;
  }): Promise<WorkflowOverviewItem[]> {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filters?.platform) {
      clauses.push('source_platform = ?');
      params.push(filters.platform);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = (await this.db.all(`SELECT * FROM workflows ${whereSql} ORDER BY id ASC`, [...params])) as unknown as WorkflowRow[];

    const items: WorkflowOverviewItem[] = [];
    for (const row of rows) {
      const health = await this.getWorkflowHealthById(row.id);
      items.push({
        ...health,
        ownerName: row.owner_name,
        isActive: row.is_active === 1,
        hasNotificationDestination: Boolean(row.notification_destination),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }

    if (filters?.healthStatus) {
      return items.filter((item) => item.healthStatus === filters.healthStatus);
    }
    return items;
  }

  public async getWorkflowOverviewById(workflowId: number): Promise<WorkflowOverviewItem> {
    const row = await this.getWorkflowRowById(workflowId);
    const health = await this.getWorkflowHealthById(row.id);
    return {
      ...health,
      ownerName: row.owner_name,
      isActive: row.is_active === 1,
      hasNotificationDestination: Boolean(row.notification_destination),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Lists recent execution history with workflow metadata and sanitized errors.
   */
  public async listRecentExecutions(filters?: {
    workflowId?: number;
    platform?: SourcePlatform;
    status?: ExecutionStatus;
    limit?: number;
  }): Promise<ExecutionHistoryItem[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.workflowId !== undefined) {
      clauses.push('e.workflow_id = ?');
      params.push(filters.workflowId);
    }
    if (filters?.platform) {
      clauses.push('e.source_platform = ?');
      params.push(filters.platform);
    }
    if (filters?.status) {
      clauses.push('e.status = ?');
      params.push(filters.status);
    }

    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 100);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = (await this.db.all(`SELECT e.*, w.name AS workflow_name, w.external_workflow_id
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         ${whereSql}
         ORDER BY e.started_at DESC, e.id DESC
         LIMIT ?`, [...params, limit])) as unknown as Array<
      ExecutionRow & { workflow_name: string; external_workflow_id: string }
    >;

    return rows.map((row) => ({
      ...mapExecutionRow(row),
      workflowName: row.workflow_name,
      externalWorkflowId: row.external_workflow_id,
    }));
  }

  /**
   * Lists incidents with optional status, severity, and workflow filters.
   */
  public async listIncidents(filters?: {
    status?: IncidentStatus;
    severity?: IncidentSeverity;
    workflowId?: number;
    limit?: number;
  }): Promise<IncidentListItem[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.status) {
      clauses.push('i.status = ?');
      params.push(filters.status);
    }
    if (filters?.severity) {
      clauses.push('i.severity = ?');
      params.push(filters.severity);
    }
    if (filters?.workflowId !== undefined) {
      clauses.push('i.workflow_id = ?');
      params.push(filters.workflowId);
    }

    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 100);
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = (await this.db.all(`SELECT i.*, w.name AS workflow_name, w.source_platform, w.external_workflow_id
         FROM incidents i
         JOIN workflows w ON w.id = i.workflow_id
         ${whereSql}
         ORDER BY i.latest_failure_at DESC, i.id DESC
         LIMIT ?`, [...params, limit])) as unknown as Array<
      IncidentRow & {
        workflow_name: string;
        source_platform: SourcePlatform;
        external_workflow_id: string;
      }
    >;

    return rows.map((row) => ({
      ...mapIncidentRow(row),
      workflowName: row.workflow_name,
      sourcePlatform: row.source_platform,
      externalWorkflowId: row.external_workflow_id,
    }));
  }

  /**
   * Returns full incident details including sanitized diagnostic error, AI summary,
   * related executions, retry tracking, and masked alert delivery history.
   */
  public async getIncidentDetails(incidentId: number): Promise<IncidentDetailsView> {
    const row = (await this.db.get(`SELECT i.*, w.name AS workflow_name, w.source_platform, w.external_workflow_id
         FROM incidents i
         JOIN workflows w ON w.id = i.workflow_id
         WHERE i.id = ?`, [incidentId])) as
      | (IncidentRow & {
          workflow_name: string;
          source_platform: SourcePlatform;
          external_workflow_id: string;
        })
      | undefined;

    if (!row) {
      throw new NotFoundError(`Incident ${incidentId} not found.`);
    }

    const incident: IncidentListItem = {
      ...mapIncidentRow(row),
      workflowName: row.workflow_name,
      sourcePlatform: row.source_platform,
      externalWorkflowId: row.external_workflow_id,
    };

    const execRows = (await this.db.all(`SELECT e.*, w.name AS workflow_name, w.external_workflow_id, ie.association_type
         FROM incident_executions ie
         JOIN executions e ON e.id = ie.execution_id
         JOIN workflows w ON w.id = e.workflow_id
         WHERE ie.incident_id = ?
         ORDER BY e.started_at DESC, e.id DESC`, [incidentId])) as unknown as Array<
      ExecutionRow & {
        workflow_name: string;
        external_workflow_id: string;
        association_type: string;
      }
    >;

    const relatedExecutions = execRows.map((execRow) => ({
      ...mapExecutionRow(execRow),
      workflowName: execRow.workflow_name,
      externalWorkflowId: execRow.external_workflow_id,
      associationType: execRow.association_type,
    }));

    const retryStateRow = (await this.db.get('SELECT * FROM retry_states WHERE incident_id = ? ORDER BY id DESC LIMIT 1', [incidentId])) as unknown as RetryStateRow | undefined;
    const retryState = retryStateRow ? mapRetryStateRow(retryStateRow) : null;
    const retryAttempts = retryState ? await this.listRetryAttempts(retryState.id) : [];

    const alertRows = (await this.db.all('SELECT * FROM alert_attempts WHERE incident_id = ? ORDER BY attempted_at DESC, id DESC', [incidentId])) as unknown as Array<{
      id: number;
      incident_id: number;
      workflow_id: number;
      channel: string;
      destination: string | null;
      trigger_reason: string;
      delivery_status: string;
      sanitized_error_message: string | null;
      attempted_at: string;
      delivered_at: string | null;
    }>;

    const alertAttempts: AlertAttemptView[] = alertRows.map((a) => ({
      id: a.id,
      incidentId: a.incident_id,
      workflowId: a.workflow_id,
      channel: a.channel,
      maskedDestination:
        a.destination && a.destination !== 'unconfigured' && !a.destination.startsWith('***')
          ? maskTelegramDestination(a.destination)
          : a.destination,
      triggerReason: a.trigger_reason,
      deliveryStatus: a.delivery_status,
      sanitizedErrorMessage: a.sanitized_error_message
        ? sanitizeDiagnosticText(a.sanitized_error_message)
        : null,
      attemptedAt: a.attempted_at,
      deliveredAt: a.delivered_at,
    }));

    return {
      incident,
      relatedExecutions,
      retryState,
      retryAttempts,
      alertAttempts,
    };
  }

  private validateExecutionInput(raw: RecordExecutionInput): NormalizedExecutionInput {
    if (!raw || typeof raw !== 'object') {
      throw new BadRequestError('Execution input must be an object.');
    }

    if (!VALID_PLATFORMS.has(raw.sourcePlatform)) {
      throw new BadRequestError('Field "sourcePlatform" must be "n8n" or "zapier".');
    }

    const externalWorkflowId = requireNonEmptyString(raw.externalWorkflowId, 'externalWorkflowId');
    const workflowName = requireNonEmptyString(raw.workflowName, 'workflowName');
    const externalExecutionId = requireNonEmptyString(
      raw.externalExecutionId,
      'externalExecutionId'
    );

    if (!VALID_STATUSES.has(raw.status)) {
      throw new BadRequestError(
        'Field "status" must be one of SUCCESS, FAILED, RUNNING, or DELAYED.'
      );
    }

    const startedAt = parseIsoTimestamp(raw.startedAt, 'startedAt');
    const completedAt =
      raw.completedAt !== undefined && raw.completedAt !== null
        ? parseIsoTimestamp(raw.completedAt, 'completedAt')
        : null;

    if (completedAt !== null && Date.parse(completedAt) < Date.parse(startedAt)) {
      throw new BadRequestError('Field "completedAt" must not be earlier than "startedAt".');
    }

    let durationMs: number | null = null;
    if (raw.durationMs !== undefined && raw.durationMs !== null) {
      if (
        typeof raw.durationMs !== 'number' ||
        !Number.isFinite(raw.durationMs) ||
        raw.durationMs < 0
      ) {
        throw new BadRequestError('Field "durationMs" must be a non-negative number.');
      }
      durationMs = Math.round(raw.durationMs);
    } else if (completedAt !== null) {
      durationMs = Date.parse(completedAt) - Date.parse(startedAt);
    }

    const sanitizedErrorMessage = sanitizeOptionalString(raw.errorMessage);

    let errorCategory: string | null = null;
    if (raw.status === 'FAILED') {
      errorCategory = normalizeErrorCategory(raw.errorCategory, sanitizedErrorMessage);
    } else if (raw.errorCategory !== undefined && raw.errorCategory !== null) {
      const explicit = raw.errorCategory.trim();
      if (explicit.length > 0) {
        errorCategory = normalizeErrorCategory(explicit, null);
      }
    }

    const retryAttemptNumber = raw.retryAttemptNumber ?? 0;
    if (!Number.isInteger(retryAttemptNumber) || retryAttemptNumber < 0) {
      throw new BadRequestError('Field "retryAttemptNumber" must be a non-negative integer.');
    }

    const originalExecutionId =
      raw.originalExecutionId !== undefined && raw.originalExecutionId !== null
        ? requireNonEmptyString(raw.originalExecutionId, 'originalExecutionId')
        : null;

    return {
      sourcePlatform: raw.sourcePlatform,
      externalWorkflowId,
      workflowName,
      externalExecutionId,
      status: raw.status,
      startedAt,
      completedAt,
      durationMs,
      sanitizedErrorMessage,
      errorCategory,
      failedStep: (() => {
        const step = sanitizeOptionalString(raw.failedStep);
        return step && step.length > 200 ? `${step.slice(0, 197)}...` : step;
      })(),
      ownerName: sanitizeOptionalString(raw.ownerName),
      notificationDestination:
        raw.notificationDestination !== undefined && raw.notificationDestination !== null
          ? raw.notificationDestination.trim() || null
          : null,
      isRetry: Boolean(raw.isRetry || originalExecutionId || raw.parentExecutionId),
      parentExecutionId: raw.parentExecutionId ?? null,
      originalExecutionId,
      retryAttemptNumber,
    };
  }

  private assertNonConflictingDuplicate(
    existing: ExecutionRow,
    existingWorkflow: WorkflowRow,
    input: NormalizedExecutionInput
  ): void {
    const conflicts: string[] = [];

    if (existingWorkflow.external_workflow_id !== input.externalWorkflowId) {
      conflicts.push('externalWorkflowId');
    }
    if (existing.started_at !== input.startedAt) {
      conflicts.push('startedAt');
    }
    if (existing.status !== input.status) {
      conflicts.push('status');
    }
    if (existing.completed_at !== input.completedAt) {
      conflicts.push('completedAt');
    }
    if (existing.duration_ms !== input.durationMs) {
      conflicts.push('durationMs');
    }
    if (existing.sanitized_error_message !== input.sanitizedErrorMessage) {
      conflicts.push('errorMessage');
    }
    if (existing.error_category !== input.errorCategory) {
      conflicts.push('errorCategory');
    }

    // A re-delivery of the same run (e.g. Zapier Autoreplay, or a platform that stamps the
    // delivery time) can carry new timestamps while describing the same outcome. Treat that
    // as an idempotent duplicate: keep the original record, count nothing twice.
    const TIMING_ONLY = new Set(['startedAt', 'completedAt', 'durationMs']);
    if (conflicts.length > 0 && conflicts.every((field) => TIMING_ONLY.has(field))) {
      this.logger.info('Re-delivered execution treated as duplicate (only timing differs)', {
        sourcePlatform: input.sourcePlatform,
        externalExecutionId: input.externalExecutionId,
        differingFields: conflicts,
      });
      return;
    }

    if (conflicts.length > 0) {
      this.logger.warn('Conflicting duplicate execution rejected', {
        sourcePlatform: input.sourcePlatform,
        externalExecutionId: input.externalExecutionId,
        conflictingFields: conflicts,
      });
      throw new ConflictError(
        `Conflicting duplicate execution "${input.externalExecutionId}" for platform "${input.sourcePlatform}" (mismatched: ${conflicts.join(', ')}).`
      );
    }
  }

  private async upsertWorkflow(input: NormalizedExecutionInput, nowIso: string): Promise<WorkflowRecord> {
    const existing = (await this.db.get('SELECT * FROM workflows WHERE source_platform = ? AND external_workflow_id = ?', [input.sourcePlatform, input.externalWorkflowId])) as WorkflowRow | undefined;

    if (existing) {
      (await this.db.run(`UPDATE workflows
           SET name = ?,
               owner_name = COALESCE(?, owner_name),
               notification_destination = COALESCE(?, notification_destination),
               updated_at = ?
           WHERE id = ?`, [input.workflowName,
          input.ownerName,
          input.notificationDestination,
          nowIso,
          existing.id]));

      return mapWorkflowRow(await this.getWorkflowRowById(existing.id));
    }

    const result = (await this.db.run(`INSERT INTO workflows (
          source_platform, external_workflow_id, name,
          owner_name, notification_destination,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`, [input.sourcePlatform,
        input.externalWorkflowId,
        input.workflowName,
        input.ownerName,
        input.notificationDestination,
        nowIso,
        nowIso]));

    return mapWorkflowRow(await this.getWorkflowRowById(Number(result.lastInsertRowid)));
  }

  private isDurationDelayed(durationMs: number | null): boolean {
    return durationMs !== null && durationMs > this.config.delayThresholdMs;
  }

  private async applyMonitoringRules(
    workflowId: number,
    execution: ExecutionRecord,
    explicitTargetCategory: string | null,
    nowIso: string
  ): Promise<{
    failureIncident: IncidentRecord | null;
    failureSeverityEscalated: boolean;
    delayIncident: IncidentRecord | null;
    resolvedIncidents: IncidentRecord[];
  }> {
    const occurredAt = execution.completedAt ?? execution.startedAt;
    let failureIncident: IncidentRecord | null = null;
    let failureSeverityEscalated = false;
    let delayIncident: IncidentRecord | null = null;
    const resolvedIncidents: IncidentRecord[] = [];

    if (execution.isDelayed) {
      delayIncident = await this.recordDelayIncident(workflowId, execution.id, occurredAt, nowIso);
    }

    if (execution.status === 'FAILED') {
      const category = execution.errorCategory ?? 'general_failure';
      const failureResult = await this.recordFailureIncident(
        workflowId,
        execution.id,
        category,
        occurredAt,
        execution.sanitizedErrorMessage,
        execution.failedStep,
        nowIso
      );
      failureIncident = failureResult.incident;
      failureSeverityEscalated = failureResult.severityEscalated;
    } else if (execution.status === 'SUCCESS') {
      const resolved = await this.resolveMatchingIncidents(
        workflowId,
        execution,
        explicitTargetCategory,
        occurredAt,
        nowIso
      );
      resolvedIncidents.push(...resolved);
    }

    return {
      failureIncident,
      failureSeverityEscalated,
      delayIncident,
      resolvedIncidents,
    };
  }

  private async recordFailureIncident(
    workflowId: number,
    executionId: number,
    errorCategory: string,
    occurredAt: string,
    sanitizedError: string | null,
    failedStep: string | null,
    nowIso: string
  ): Promise<{ incident: IncidentRecord; severityEscalated: boolean }> {
    const activeIncident = (await this.db.get(`SELECT * FROM incidents
         WHERE workflow_id = ?
           AND incident_type = 'FAILURE'
           AND error_category = ?
           AND status IN ('OPEN', 'ACKNOWLEDGED')
         ORDER BY id ASC
         LIMIT 1`, [workflowId, errorCategory])) as IncidentRow | undefined;

    if (!activeIncident) {
      const initialSeverity: IncidentSeverity =
        this.config.failureThresholdCount <= 1 ? 'CRITICAL' : 'DEGRADED';

      const insertResult = (await this.db.run(`INSERT INTO incidents (
            workflow_id, incident_type, error_category, status, severity,
            failure_count, first_failure_at, latest_failure_at,
            sanitized_diagnostic_error, failed_step, created_at, updated_at
          ) VALUES (?, 'FAILURE', ?, 'OPEN', ?, 1, ?, ?, ?, ?, ?, ?)`, [workflowId,
          errorCategory,
          initialSeverity,
          occurredAt,
          occurredAt,
          sanitizedError,
          failedStep,
          nowIso,
          nowIso]));

      const incidentId = Number(insertResult.lastInsertRowid);
      await this.linkIncidentExecution(incidentId, executionId, 'FAILURE', nowIso);

      return {
        incident: mapIncidentRow(await this.getIncidentRowById(incidentId)),
        severityEscalated: initialSeverity === 'CRITICAL',
      };
    }

    await this.linkIncidentExecution(activeIncident.id, executionId, 'FAILURE', nowIso);

    const linkedFailures = (await this.db.all(`SELECT COALESCE(e.completed_at, e.started_at) AS occurred_at
         FROM incident_executions ie
         JOIN executions e ON e.id = ie.execution_id
         WHERE ie.incident_id = ? AND ie.association_type = 'FAILURE'`, [activeIncident.id])) as Array<{ occurred_at: string }>;

    const timestamps = linkedFailures.map((row) => Date.parse(row.occurred_at));
    const latestMs = Math.max(...timestamps);
    const firstMs = Math.min(...timestamps);
    const windowStartMs = latestMs - this.config.failureWindowMs;
    const failuresInWindow = timestamps.filter(
      (ms) => ms >= windowStartMs && ms <= latestMs
    ).length;

    const nextSeverity: IncidentSeverity =
      activeIncident.severity === 'CRITICAL' ||
      failuresInWindow >= this.config.failureThresholdCount
        ? 'CRITICAL'
        : 'DEGRADED';
    const severityEscalated =
      activeIncident.severity !== 'CRITICAL' && nextSeverity === 'CRITICAL';

    (await this.db.run(`UPDATE incidents
         SET failure_count = ?,
             first_failure_at = ?,
             latest_failure_at = ?,
             severity = ?,
             sanitized_diagnostic_error = COALESCE(?, sanitized_diagnostic_error),
             failed_step = COALESCE(?, failed_step),
             updated_at = ?
         WHERE id = ?`, [linkedFailures.length,
        new Date(firstMs).toISOString(),
        new Date(latestMs).toISOString(),
        nextSeverity,
        sanitizedError,
        failedStep,
        nowIso,
        activeIncident.id]));

    return {
      incident: mapIncidentRow(await this.getIncidentRowById(activeIncident.id)),
      severityEscalated,
    };
  }

  private async recordDelayIncident(
    workflowId: number,
    executionId: number,
    occurredAt: string,
    nowIso: string
  ): Promise<IncidentRecord> {
    const activeDelay = (await this.db.get(`SELECT * FROM incidents
         WHERE workflow_id = ?
           AND incident_type = 'DELAY'
           AND error_category = ?
           AND status IN ('OPEN', 'ACKNOWLEDGED')
         ORDER BY id ASC
         LIMIT 1`, [workflowId, DELAY_ERROR_CATEGORY])) as IncidentRow | undefined;

    const diagnostic = `Execution exceeded delay threshold of ${Math.round(
      this.config.delayThresholdMs / 1000
    )} seconds.`;

    if (!activeDelay) {
      const insertResult = (await this.db.run(`INSERT INTO incidents (
            workflow_id, incident_type, error_category, status, severity,
            failure_count, first_failure_at, latest_failure_at,
            sanitized_diagnostic_error, created_at, updated_at
          ) VALUES (?, 'DELAY', ?, 'OPEN', 'DEGRADED', 1, ?, ?, ?, ?, ?)`, [workflowId, DELAY_ERROR_CATEGORY, occurredAt, occurredAt, diagnostic, nowIso, nowIso]));

      const incidentId = Number(insertResult.lastInsertRowid);
      await this.linkIncidentExecution(incidentId, executionId, 'DELAY', nowIso);

      return mapIncidentRow(await this.getIncidentRowById(incidentId));
    }

    await this.linkIncidentExecution(activeDelay.id, executionId, 'DELAY', nowIso);

    const linkedDelays = (await this.db.get(`SELECT COUNT(*) AS count
         FROM incident_executions
         WHERE incident_id = ? AND association_type = 'DELAY'`, [activeDelay.id])) as { count: number };

    const firstFailureAt =
      Date.parse(occurredAt) < Date.parse(activeDelay.first_failure_at)
        ? occurredAt
        : activeDelay.first_failure_at;
    const latestFailureAt =
      Date.parse(occurredAt) > Date.parse(activeDelay.latest_failure_at)
        ? occurredAt
        : activeDelay.latest_failure_at;

    // Delay alone never escalates an incident to CRITICAL.
    (await this.db.run(`UPDATE incidents
         SET failure_count = ?,
             first_failure_at = ?,
             latest_failure_at = ?,
             severity = 'DEGRADED',
             updated_at = ?
         WHERE id = ?`, [linkedDelays.count, firstFailureAt, latestFailureAt, nowIso, activeDelay.id]));

    return mapIncidentRow(await this.getIncidentRowById(activeDelay.id));
  }

  private async resolveMatchingIncidents(
    workflowId: number,
    execution: ExecutionRecord,
    explicitTargetCategory: string | null,
    resolvedAt: string,
    nowIso: string
  ): Promise<IncidentRecord[]> {
    let targetRows: IncidentRow[] = [];

    if (explicitTargetCategory !== null) {
      if (explicitTargetCategory === DELAY_ERROR_CATEGORY && !execution.isDelayed) {
        targetRows = (await this.db.all(`SELECT * FROM incidents
             WHERE workflow_id = ?
               AND incident_type = 'DELAY'
               AND error_category = ?
               AND status IN ('OPEN', 'ACKNOWLEDGED')`, [workflowId, DELAY_ERROR_CATEGORY])) as unknown as IncidentRow[];
      } else {
        targetRows = (await this.db.all(`SELECT * FROM incidents
             WHERE workflow_id = ?
               AND incident_type = 'FAILURE'
               AND error_category = ?
               AND status IN ('OPEN', 'ACKNOWLEDGED')`, [workflowId, explicitTargetCategory])) as unknown as IncidentRow[];
      }
    } else if (execution.parentExecutionId !== null) {
      targetRows = (await this.db.all(`SELECT i.*
           FROM incidents i
           JOIN incident_executions ie ON ie.incident_id = i.id
           WHERE i.workflow_id = ?
             AND ie.execution_id = ?
             AND i.status IN ('OPEN', 'ACKNOWLEDGED')
             AND (? = 0 OR i.incident_type != 'DELAY')`, [workflowId, execution.parentExecutionId, execution.isDelayed ? 1 : 0])) as unknown as IncidentRow[];
    } else {
      if (!execution.isDelayed) {
        const activeDelayRows = (await this.db.all(`SELECT * FROM incidents
             WHERE workflow_id = ?
               AND incident_type = 'DELAY'
               AND status IN ('OPEN', 'ACKNOWLEDGED')`, [workflowId])) as unknown as IncidentRow[];
        targetRows.push(...activeDelayRows);
      }

      const activeFailureRows = (await this.db.all(`SELECT * FROM incidents
           WHERE workflow_id = ?
             AND incident_type = 'FAILURE'
             AND status IN ('OPEN', 'ACKNOWLEDGED')`, [workflowId])) as unknown as IncidentRow[];

      // Resolve an unambiguous single active failure incident on normal workflow recovery;
      // when multiple distinct failure categories are active, require explicit category or parent match.
      if (activeFailureRows.length === 1) {
        targetRows.push(activeFailureRows[0]);
      }
    }

    const resolved: IncidentRecord[] = [];
    for (const row of targetRows) {
      (await this.db.run(`UPDATE incidents
           SET status = 'RESOLVED',
               resolved_at = ?,
               resolution_method = 'AUTOMATIC_RECOVERY',
               recovery_execution_id = ?,
               updated_at = ?
           WHERE id = ?`, [resolvedAt, execution.id, nowIso, row.id]));

      await this.linkIncidentExecution(row.id, execution.id, 'RECOVERY', nowIso);

      resolved.push(mapIncidentRow(await this.getIncidentRowById(row.id)));
    }

    return resolved;
  }

  private async resolveRootParentExecutionId(
    workflowId: number,
    input: NormalizedExecutionInput
  ): Promise<number | null> {
    if (input.parentExecutionId !== null) {
      const parentRow = (await this.db.get('SELECT id, workflow_id, parent_execution_id FROM executions WHERE id = ?', [input.parentExecutionId])) as
        | { id: number; workflow_id: number; parent_execution_id: number | null }
        | undefined;
      if (!parentRow) {
        throw new BadRequestError('Referenced parentExecutionId does not exist.');
      }
      if (parentRow.workflow_id !== workflowId) {
        throw new BadRequestError('Referenced parentExecutionId belongs to a different workflow.');
      }
      return parentRow.parent_execution_id ?? parentRow.id;
    }

    if (input.originalExecutionId !== null) {
      const parentRow = (await this.db.get(`SELECT id, workflow_id, parent_execution_id
           FROM executions
           WHERE source_platform = ? AND external_execution_id = ?`, [input.sourcePlatform, input.originalExecutionId])) as
        | { id: number; workflow_id: number; parent_execution_id: number | null }
        | undefined;
      if (!parentRow) {
        throw new BadRequestError(
          `Referenced originalExecutionId "${input.originalExecutionId}" does not exist.`
        );
      }
      if (parentRow.workflow_id !== workflowId) {
        throw new BadRequestError(
          'Referenced originalExecutionId belongs to a different workflow.'
        );
      }
      return parentRow.parent_execution_id ?? parentRow.id;
    }

    return null;
  }

  private async evaluateRetryState(
    workflow: WorkflowRecord,
    execution: ExecutionRecord,
    failureIncident: IncidentRecord | null,
    resolvedIncidents: IncidentRecord[],
    now: Date
  ): Promise<{ retryState: RetryStateRecord | null; retryExhausted: boolean }> {
    const nowIso = now.toISOString();

    if (execution.status === 'SUCCESS') {
      let updatedState: RetryStateRecord | null = null;

      if (execution.parentExecutionId !== null) {
        const existing = (await this.db.get('SELECT * FROM retry_states WHERE original_execution_id = ?', [execution.parentExecutionId])) as unknown as RetryStateRow | undefined;

        if (existing && existing.status !== 'SUCCEEDED') {
          (await this.db.run(`UPDATE retry_states
               SET status = 'SUCCEEDED',
                   latest_execution_id = ?,
                   scheduled_retry_at = NULL,
                   claim_expires_at = NULL,
                   last_decision_reason = 'Verified recovery execution succeeded.',
                   updated_at = ?
               WHERE id = ?`, [execution.id, nowIso, existing.id]));

          updatedState = mapRetryStateRow(
            (await this.db.get('SELECT * FROM retry_states WHERE id = ?', [existing.id])) as unknown as RetryStateRow
          );
        }
      }

      for (const inc of resolvedIncidents) {
        (await this.db.run(`UPDATE retry_states
             SET status = 'CANCELLED',
                 scheduled_retry_at = NULL,
                 claim_expires_at = NULL,
                 last_decision_reason = 'Incident resolved by verified successful execution.',
                 updated_at = ?
             WHERE incident_id = ?
               AND status IN ('PENDING', 'SCHEDULED', 'DISPATCHED')`, [nowIso, inc.id]));
      }

      return { retryState: updatedState, retryExhausted: false };
    }

    if (execution.status !== 'FAILED') {
      return { retryState: null, retryExhausted: false };
    }

    const rootExecutionId = execution.parentExecutionId ?? execution.id;
    const existing = (await this.db.get('SELECT * FROM retry_states WHERE original_execution_id = ?', [rootExecutionId])) as unknown as RetryStateRow | undefined;

    const retryable = isRetryableErrorCategory(execution.errorCategory);
    const hasCallback = Boolean(
      resolveConfiguredCallbackUrl(
        this.retryConfig,
        workflow.sourcePlatform,
        workflow.externalWorkflowId
      )
    );

    if (!existing) {
      let status: RetryStateStatus;
      let scheduledRetryAt: string | null = null;
      let reason: string;
      let retryExhausted = false;

      if (!retryable) {
        status = 'NON_RETRYABLE';
        reason = `Non-retryable error category: ${execution.errorCategory ?? 'unknown'}.`;
      } else if (this.retryConfig.maxAttempts <= 0) {
        status = 'EXHAUSTED';
        reason = 'Configured maximum retry attempts is 0.';
        retryExhausted = true;
      } else if (!hasCallback) {
        status = 'NO_CALLBACK';
        reason = 'No valid retry callback configured.';
      } else {
        status = 'SCHEDULED';
        scheduledRetryAt = new Date(now.getTime() + this.retryConfig.firstDelayMs).toISOString();
        reason = 'First retry scheduled.';
      }

      const res = (await this.db.run(`INSERT INTO retry_states (
            original_execution_id, workflow_id, incident_id, latest_execution_id,
            is_retryable, attempt_count, max_attempts, status,
            scheduled_retry_at, last_decision_reason, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`, [rootExecutionId,
          workflow.id,
          failureIncident?.id ?? null,
          execution.id,
          retryable ? 1 : 0,
          this.retryConfig.maxAttempts,
          status,
          scheduledRetryAt,
          reason,
          nowIso,
          nowIso]));

      const created = (await this.db.get('SELECT * FROM retry_states WHERE id = ?', [Number(res.lastInsertRowid)])) as unknown as RetryStateRow;
      return {
        retryState: mapRetryStateRow(created),
        retryExhausted,
      };
    }

    const effectiveAttempts = Math.max(existing.attempt_count, execution.retryAttemptNumber);
    let status: RetryStateStatus;
    let scheduledRetryAt: string | null = null;
    let reason: string;
    let retryExhausted = false;

    if (!retryable) {
      status = 'NON_RETRYABLE';
      reason = `Non-retryable error category: ${execution.errorCategory ?? 'unknown'}.`;
    } else if (effectiveAttempts >= existing.max_attempts) {
      status = 'EXHAUSTED';
      reason = `Maximum retry attempts (${existing.max_attempts}) exhausted.`;
      retryExhausted = true;
    } else if (!hasCallback) {
      status = 'NO_CALLBACK';
      reason = 'No valid retry callback configured.';
    } else {
      const delayMs =
        effectiveAttempts === 0 ? this.retryConfig.firstDelayMs : this.retryConfig.secondDelayMs;
      status = 'SCHEDULED';
      scheduledRetryAt = new Date(now.getTime() + delayMs).toISOString();
      reason = 'Next retry scheduled.';
    }

    (await this.db.run(`UPDATE retry_states
         SET incident_id = COALESCE(?, incident_id),
             latest_execution_id = ?,
             is_retryable = ?,
             attempt_count = ?,
             status = ?,
             scheduled_retry_at = ?,
             claim_expires_at = NULL,
             last_decision_reason = ?,
             updated_at = ?
         WHERE id = ?`, [failureIncident?.id ?? null,
        execution.id,
        retryable ? 1 : 0,
        effectiveAttempts,
        status,
        scheduledRetryAt,
        reason,
        nowIso,
        existing.id]));

    const updated = (await this.db.get('SELECT * FROM retry_states WHERE id = ?', [existing.id])) as unknown as RetryStateRow;
    return {
      retryState: mapRetryStateRow(updated),
      retryExhausted,
    };
  }

  private async linkIncidentExecution(
    incidentId: number,
    executionId: number,
    associationType: string,
    nowIso: string
  ): Promise<void> {
    (await this.db.run(`INSERT INTO incident_executions (
          incident_id, execution_id, association_type, created_at
        ) VALUES (?, ?, ?, ?)
        ON CONFLICT DO NOTHING`, [incidentId, executionId, associationType, nowIso]));
  }

  private async getWorkflowRowById(id: number): Promise<WorkflowRow> {
    const row = (await this.db.get('SELECT * FROM workflows WHERE id = ?', [id]));
    if (!row) {
      throw new NotFoundError(`Workflow ${id} not found.`);
    }
    return row as unknown as WorkflowRow;
  }

  private async getExecutionRowById(id: number): Promise<ExecutionRow> {
    const row = (await this.db.get('SELECT * FROM executions WHERE id = ?', [id]));
    if (!row) {
      throw new NotFoundError(`Execution ${id} not found.`);
    }
    return row as unknown as ExecutionRow;
  }

  private async getIncidentRowById(id: number): Promise<IncidentRow> {
    const row = (await this.db.get('SELECT * FROM incidents WHERE id = ?', [id]));
    if (!row) {
      throw new NotFoundError(`Incident ${id} not found.`);
    }
    return row as unknown as IncidentRow;
  }

  private async inTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

}
