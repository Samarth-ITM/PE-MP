import { BadRequestError } from '../errors/httpErrors.js';
import type { ExecutionStatus, RecordExecutionInput } from '../types/monitoring.js';
import {
  extractDurationMs,
  extractFailedStep,
  extractSanitizedErrorMessage,
  isPlainObject,
  mapExecutionStatus,
  readIdentifier,
  readOptionalString,
} from './adapterHelpers.js';

const PLATFORM_LABEL = 'Zapier';

const ZAPIER_STATUS_MAP: Record<string, ExecutionStatus> = {
  success: 'SUCCESS',
  succeeded: 'SUCCESS',
  ok: 'SUCCESS',
  completed: 'SUCCESS',
  error: 'FAILED',
  failed: 'FAILED',
  halted: 'FAILED',
  stopped: 'FAILED',
  running: 'RUNNING',
  pending: 'RUNNING',
  waiting: 'RUNNING',
  playing: 'RUNNING',
  delayed: 'DELAYED',
};

function readNestedObject(
  payload: Record<string, unknown>,
  key: string
): Record<string, unknown> | null {
  const value = payload[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (!isPlainObject(value)) {
    throw new BadRequestError(`Zapier payload "${key}" must be an object.`);
  }
  return value;
}

/**
 * Translates a Zapier webhook payload (Zapier Manager / Webhooks by Zapier)
 * into the internal RecordExecutionInput expected by MonitoringService.
 */
export function mapZapierPayloadToExecutionInput(payload: unknown): RecordExecutionInput {
  if (!isPlainObject(payload)) {
    throw new BadRequestError('Zapier webhook payload must be a JSON object.');
  }

  const rawPlatform = payload.sourcePlatform ?? payload.platform;
  if (rawPlatform !== undefined && rawPlatform !== null) {
    if (typeof rawPlatform !== 'string' || rawPlatform.trim().toLowerCase() !== 'zapier') {
      throw new BadRequestError('Zapier webhook payload platform must be "zapier" if provided.');
    }
  }

  const zapObj = readNestedObject(payload, 'zap');
  const workflowObj = readNestedObject(payload, 'workflow');
  const attemptObj = readNestedObject(payload, 'attempt');
  const runObj = readNestedObject(payload, 'run');
  const executionObj = readNestedObject(payload, 'execution');

  const execContainer = attemptObj ?? runObj ?? executionObj;
  const wfContainer = zapObj ?? workflowObj;

  const externalWorkflowId = readIdentifier(
    wfContainer?.id ??
      payload.zapId ??
      payload.zap_id ??
      payload.workflowId ??
      payload.workflow_id,
    'zap.id / zapId / workflowId',
    PLATFORM_LABEL
  );

  const workflowName = readIdentifier(
    wfContainer?.name ??
      wfContainer?.title ??
      payload.zapName ??
      payload.zap_name ??
      payload.zapTitle ??
      payload.zap_title ??
      payload.workflowName ??
      payload.workflow_name,
    'zap.name / zapName / workflowName',
    PLATFORM_LABEL
  );

  const externalExecutionId = readIdentifier(
    execContainer?.id ??
      payload.executionId ??
      payload.execution_id ??
      payload.attemptId ??
      payload.attempt_id ??
      payload.runId ??
      payload.run_id,
    'attempt.id / executionId / attemptId',
    PLATFORM_LABEL
  );

  const status = mapExecutionStatus(
    execContainer?.status ?? payload.status,
    ZAPIER_STATUS_MAP,
    PLATFORM_LABEL
  );

  const startedAt = readIdentifier(
    execContainer?.startedAt ??
      execContainer?.started_at ??
      payload.startedAt ??
      payload.started_at,
    'attempt.startedAt / startedAt',
    PLATFORM_LABEL
  );

  const completedAtRaw =
    execContainer?.completedAt ??
    execContainer?.completed_at ??
    execContainer?.endedAt ??
    execContainer?.ended_at ??
    execContainer?.stoppedAt ??
    payload.completedAt ??
    payload.completed_at ??
    payload.endedAt ??
    payload.ended_at ??
    payload.haltedAt ??
    payload.halted_at;

  const completedAt =
    completedAtRaw !== undefined && completedAtRaw !== null
      ? readIdentifier(completedAtRaw, 'completedAt / endedAt', PLATFORM_LABEL)
      : null;

  const durationMs = extractDurationMs(
    execContainer?.durationMs ??
      execContainer?.duration_ms ??
      payload.durationMs ??
      payload.duration_ms,
    execContainer?.durationSeconds ??
      execContainer?.duration_seconds ??
      payload.durationSeconds ??
      payload.duration_seconds,
    PLATFORM_LABEL
  );

  const errorMessage = extractSanitizedErrorMessage(
    [
      payload.errorMessage,
      payload.error_message,
      execContainer?.errorMessage,
      execContainer?.error_message,
      execContainer?.error,
      payload.error,
    ],
    PLATFORM_LABEL
  );

  const errorCategory = readOptionalString(
    execContainer?.errorCategory ??
      execContainer?.error_category ??
      payload.errorCategory ??
      payload.error_category,
    'errorCategory',
    PLATFORM_LABEL
  );

  const ownerName = readOptionalString(
    payload.ownerName ?? payload.owner_name ?? payload.owner ?? wfContainer?.owner,
    'ownerName',
    PLATFORM_LABEL
  );

  const notificationDestination = readOptionalString(
    payload.notificationDestination ??
      payload.notification_destination ??
      wfContainer?.notificationDestination,
    'notificationDestination',
    PLATFORM_LABEL
  );

  const originalExecutionIdRaw =
    execContainer?.originalExecutionId ??
    execContainer?.original_execution_id ??
    execContainer?.retryOf ??
    execContainer?.retry_of ??
    payload.originalExecutionId ??
    payload.original_execution_id ??
    payload.retryOf ??
    payload.retry_of;
  const originalExecutionId =
    originalExecutionIdRaw !== undefined && originalExecutionIdRaw !== null
      ? readIdentifier(
          originalExecutionIdRaw,
          'originalExecutionId / retryOf',
          PLATFORM_LABEL
        )
      : null;

  const rawRetryAttempt =
    execContainer?.retryAttemptNumber ??
    execContainer?.retry_attempt_number ??
    payload.retryAttemptNumber ??
    payload.retry_attempt_number;
  let retryAttemptNumber = 0;
  if (rawRetryAttempt !== undefined && rawRetryAttempt !== null) {
    if (
      typeof rawRetryAttempt !== 'number' ||
      !Number.isInteger(rawRetryAttempt) ||
      rawRetryAttempt < 0
    ) {
      throw new BadRequestError(
        `${PLATFORM_LABEL} payload "retryAttemptNumber" must be a non-negative integer.`
      );
    }
    retryAttemptNumber = rawRetryAttempt;
  }

  const zapErrorObj = isPlainObject(payload.error) ? payload.error : null;
  const failedStep =
    status === 'FAILED' || status === 'DELAYED'
      ? extractFailedStep([
          payload.failedStep,
          payload.failed_step,
          payload.stepTitle,
          payload.step_title,
          execContainer?.failedStep,
          execContainer?.step,
          zapErrorObj?.step,
          payload.step,
        ])
      : null;

  return {
    sourcePlatform: 'zapier',
    externalWorkflowId,
    workflowName,
    externalExecutionId,
    status,
    startedAt,
    completedAt,
    durationMs,
    errorMessage,
    errorCategory,
    failedStep,
    ownerName,
    notificationDestination,
    isRetry: originalExecutionId !== null || retryAttemptNumber > 0,
    originalExecutionId,
    retryAttemptNumber,
  };
}
