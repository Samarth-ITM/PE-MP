import { BadRequestError } from '../errors/httpErrors.js';
import type { ExecutionStatus } from '../types/monitoring.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readIdentifier(
  value: unknown,
  fieldName: string,
  platformLabel: string
): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  throw new BadRequestError(
    `${platformLabel} payload field "${fieldName}" must be a non-empty string or number.`
  );
}

export function readOptionalString(
  value: unknown,
  fieldName: string,
  platformLabel: string
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestError(`${platformLabel} payload field "${fieldName}" must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractSanitizedErrorMessage(
  candidates: unknown[],
  platformLabel: string
): string | null {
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
      throw new BadRequestError(
        `${platformLabel} payload "error" object must contain a string "message".`
      );
    }
    throw new BadRequestError(
      `${platformLabel} payload error field must be a string or an object with "message".`
    );
  }

  return null;
}

export function mapExecutionStatus(
  rawStatus: unknown,
  statusMap: Record<string, ExecutionStatus>,
  platformLabel: string
): ExecutionStatus {
  if (typeof rawStatus !== 'string' || rawStatus.trim().length === 0) {
    throw new BadRequestError(`${platformLabel} payload must include a valid execution "status".`);
  }
  const mapped = statusMap[rawStatus.trim().toLowerCase()];
  if (!mapped) {
    throw new BadRequestError(
      `Unsupported ${platformLabel} execution status "${rawStatus.trim()}".`
    );
  }
  return mapped;
}

export function extractDurationMs(
  rawDurationMs: unknown,
  rawDurationSec: unknown,
  platformLabel: string
): number | null {
  if (rawDurationMs !== undefined && rawDurationMs !== null) {
    if (typeof rawDurationMs !== 'number' || !Number.isFinite(rawDurationMs) || rawDurationMs < 0) {
      throw new BadRequestError(`${platformLabel} payload "durationMs" must be a non-negative number.`);
    }
    return Math.round(rawDurationMs);
  }

  if (rawDurationSec !== undefined && rawDurationSec !== null) {
    if (
      typeof rawDurationSec !== 'number' ||
      !Number.isFinite(rawDurationSec) ||
      rawDurationSec < 0
    ) {
      throw new BadRequestError(
        `${platformLabel} payload "durationSeconds" must be a non-negative number.`
      );
    }
    return Math.round(rawDurationSec * 1000);
  }

  return null;
}

/**
 * Reads the name of the step/node that failed, if the platform reported one.
 * Optional context: unusable values are ignored instead of rejecting the whole event.
 */
export function extractFailedStep(candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return sanitizeDiagnosticText(candidate.trim()).slice(0, 200);
    }
    if (isPlainObject(candidate)) {
      const named = candidate.name ?? candidate.title;
      if (typeof named === 'string' && named.trim().length > 0) {
        return sanitizeDiagnosticText(named.trim()).slice(0, 200);
      }
    }
  }
  return null;
}
