import { BadRequestError } from '../errors/httpErrors.js';
import type { ExecutionStatus, RecordExecutionInput } from '../types/monitoring.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import { extractFailedStep } from './adapterHelpers.js';

const STATUS_MAP: Record<string, ExecutionStatus> = {
  success: 'SUCCESS',
  succeeded: 'SUCCESS',
  ok: 'SUCCESS',
  error: 'FAILED',
  failed: 'FAILED',
  crashed: 'FAILED',
  running: 'RUNNING',
  new: 'RUNNING',
  waiting: 'RUNNING',
  delayed: 'DELAYED',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readIdentifier(value: unknown, fieldName: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  throw new BadRequestError(`n8n payload field "${fieldName}" must be a non-empty string or number.`);
}

function readTimestampString(value: unknown, fieldName: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  throw new BadRequestError(`n8n payload field "${fieldName}" must be a valid ISO-8601 timestamp string.`);
}

function readOptionalString(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestError(`n8n payload field "${fieldName}" must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractErrorMessage(
  payload: Record<string, unknown>,
  executionObj: Record<string, unknown> | null
): string | null {
  const candidates = [
    payload.errorMessage,
    executionObj?.errorMessage,
    executionObj?.error,
    payload.error,
  ];

  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) {
      continue;
    }
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) {
        return sanitizeDiagnosticText(trimmed);
      }
      continue;
    }
    if (isPlainObject(candidate)) {
      if (typeof candidate.message === 'string') {
        const trimmed = candidate.message.trim();
        if (trimmed.length > 0) {
          return sanitizeDiagnosticText(trimmed);
        }
        continue;
      }
      throw new BadRequestError('n8n payload "error" object must contain a string "message".');
    }
    throw new BadRequestError('n8n payload error field must be a string or an object with "message".');
  }

  return null;
}

function mapN8nStatus(rawStatus: unknown): ExecutionStatus {
  if (typeof rawStatus !== 'string' || rawStatus.trim().length === 0) {
    throw new BadRequestError('n8n payload must include a valid execution "status".');
  }
  const mapped = STATUS_MAP[rawStatus.trim().toLowerCase()];
  if (!mapped) {
    throw new BadRequestError(`Unsupported n8n execution status "${rawStatus.trim()}".`);
  }
  return mapped;
}

function extractDurationMs(
  payload: Record<string, unknown>,
  executionObj: Record<string, unknown> | null
): number | null {
  const rawDurationMs = executionObj?.durationMs ?? payload.durationMs;
  if (rawDurationMs !== undefined && rawDurationMs !== null) {
    if (typeof rawDurationMs !== 'number' || !Number.isFinite(rawDurationMs) || rawDurationMs < 0) {
      throw new BadRequestError('n8n payload "durationMs" must be a non-negative number.');
    }
    return Math.round(rawDurationMs);
  }

  const rawDurationSec = executionObj?.durationSeconds ?? payload.durationSeconds;
  if (rawDurationSec !== undefined && rawDurationSec !== null) {
    if (
      typeof rawDurationSec !== 'number' ||
      !Number.isFinite(rawDurationSec) ||
      rawDurationSec < 0
    ) {
      throw new BadRequestError('n8n payload "durationSeconds" must be a non-negative number.');
    }
    return Math.round(rawDurationSec * 1000);
  }

  return null;
}

/**
 * Translates an n8n webhook payload (Error Trigger / Execution object or flat JSON)
 * into the internal RecordExecutionInput expected by MonitoringService.
 */
export function mapN8nPayloadToExecutionInput(payload: unknown): RecordExecutionInput {
  if (!isPlainObject(payload)) {
    throw new BadRequestError('n8n webhook payload must be a JSON object.');
  }

  const rawPlatform = payload.sourcePlatform ?? payload.platform;
  if (rawPlatform !== undefined && rawPlatform !== null) {
    if (typeof rawPlatform !== 'string' || rawPlatform.trim().toLowerCase() !== 'n8n') {
      throw new BadRequestError('n8n webhook payload platform must be "n8n" if provided.');
    }
  }

  if (payload.workflow !== undefined && !isPlainObject(payload.workflow)) {
    throw new BadRequestError('n8n payload "workflow" must be an object.');
  }
  if (payload.execution !== undefined && !isPlainObject(payload.execution)) {
    throw new BadRequestError('n8n payload "execution" must be an object.');
  }

  const workflowObj = isPlainObject(payload.workflow) ? payload.workflow : null;
  const executionObj = isPlainObject(payload.execution) ? payload.execution : null;

  const externalWorkflowId = readIdentifier(
    workflowObj?.id ?? payload.workflowId,
    'workflow.id / workflowId'
  );
  const workflowName = readIdentifier(
    workflowObj?.name ?? payload.workflowName,
    'workflow.name / workflowName'
  );
  const externalExecutionId = readIdentifier(
    executionObj?.id ?? payload.executionId,
    'execution.id / executionId'
  );

  const status = mapN8nStatus(executionObj?.status ?? payload.status);

  const startedAt = readTimestampString(
    executionObj?.startedAt ?? payload.startedAt,
    'execution.startedAt / startedAt'
  );

  const completedAtRaw =
    executionObj?.stoppedAt ??
    executionObj?.completedAt ??
    executionObj?.finishedAt ??
    payload.completedAt ??
    payload.stoppedAt;
  const completedAt =
    completedAtRaw !== undefined && completedAtRaw !== null
      ? readTimestampString(completedAtRaw, 'completedAt / stoppedAt')
      : null;

  const durationMs = extractDurationMs(payload, executionObj);
  const errorMessage = extractErrorMessage(payload, executionObj);
  const errorCategory = readOptionalString(
    executionObj?.errorCategory ?? payload.errorCategory,
    'errorCategory'
  );
  const errorObj = isPlainObject(executionObj?.error)
    ? executionObj.error
    : isPlainObject(payload.error)
      ? payload.error
      : null;
  // n8n Error Trigger exposes execution.lastNodeExecuted and execution.error.node.name.
  const failedStep =
    status === 'FAILED' || status === 'DELAYED'
      ? extractFailedStep([
          payload.failedStep,
          payload.failedNode,
          executionObj?.failedStep,
          errorObj?.node,
          executionObj?.lastNodeExecuted,
          payload.lastNodeExecuted,
        ])
      : null;
  const ownerName = readOptionalString(
    payload.ownerName ?? payload.owner ?? workflowObj?.owner,
    'ownerName'
  );
  const notificationDestination = readOptionalString(
    payload.notificationDestination ?? workflowObj?.notificationDestination,
    'notificationDestination'
  );

  const originalExecutionIdRaw =
    executionObj?.retryOf ??
    executionObj?.originalExecutionId ??
    payload.originalExecutionId ??
    payload.retryOf;
  const originalExecutionId =
    originalExecutionIdRaw !== undefined && originalExecutionIdRaw !== null
      ? readIdentifier(originalExecutionIdRaw, 'execution.retryOf / originalExecutionId')
      : null;

  const rawRetryAttempt = executionObj?.retryAttemptNumber ?? payload.retryAttemptNumber;
  let retryAttemptNumber = 0;
  if (rawRetryAttempt !== undefined && rawRetryAttempt !== null) {
    if (
      typeof rawRetryAttempt !== 'number' ||
      !Number.isInteger(rawRetryAttempt) ||
      rawRetryAttempt < 0
    ) {
      throw new BadRequestError('n8n payload "retryAttemptNumber" must be a non-negative integer.');
    }
    retryAttemptNumber = rawRetryAttempt;
  }

  return {
    sourcePlatform: 'n8n',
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
