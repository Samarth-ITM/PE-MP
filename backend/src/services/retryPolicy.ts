import type { RetryConfig } from '../config/env.js';
import type { SourcePlatform } from '../types/monitoring.js';
import { validateSafeCallbackUrl } from '../utils/urlSecurity.js';

const RETRYABLE_CATEGORIES: ReadonlySet<string> = new Set([
  'http_503',
  'http_429',
  'http_5xx',
  'timeout',
  'network_error',
  'transient_error',
  'retryable',
]);

/**
 * Deterministically classifies whether a normalized failure category is eligible for automatic retry.
 */
export function isRetryableErrorCategory(category: string | null | undefined): boolean {
  if (!category) {
    return false;
  }
  return RETRYABLE_CATEGORIES.has(category.trim().toLowerCase());
}

/**
 * Resolves a server-configured, SSRF-validated callback URL for a workflow or platform.
 * Never reads arbitrary callback URLs from untrusted execution payloads.
 */
export function resolveConfiguredCallbackUrl(
  retryConfig: RetryConfig,
  sourcePlatform: SourcePlatform,
  externalWorkflowId: string
): string | null {
  const workflowKey = `${sourcePlatform}:${externalWorkflowId}`;
  const raw =
    retryConfig.workflowCallbacks[workflowKey] ??
    retryConfig.callbackUrls[sourcePlatform] ??
    null;

  if (!raw) {
    return null;
  }

  try {
    return validateSafeCallbackUrl(raw, {
      allowLocalhostHttp: retryConfig.allowLocalhostCallbacks,
    });
  } catch {
    return null;
  }
}
