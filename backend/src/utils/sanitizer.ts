const REDACTED = '[REDACTED]';

const AUTH_HEADER_PATTERN =
  /\b(Authorization\s*:\s*)(?:Bearer|Basic|Token)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const BEARER_TOKEN_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]{8,}=*/gi;
const URL_CREDENTIALS_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/g;
const KEY_VALUE_SECRET_PATTERN =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|auth[_-]?token|x-api-key|secret|password|passwd|pwd|token)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?!\[REDACTED\])[^\s,;]+)/gi;
const KNOWN_TOKEN_PREFIX_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|pk_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|bot\d{6,}:[A-Za-z0-9_-]{20,})\b/g;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_PATTERN =
  /(?<!\d)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?!\d)|(?<!\d)\+\d{1,3}[\s.-]?\d{8,14}(?!\d)/g;

/**
 * Redacts secrets, credentials, tokens, emails, and phone numbers from diagnostic text.
 */
export function sanitizeDiagnosticText(input: string): string {
  return input
    .replace(URL_CREDENTIALS_PATTERN, `$1${REDACTED}:${REDACTED}@`)
    .replace(AUTH_HEADER_PATTERN, `$1${REDACTED}`)
    .replace(BEARER_TOKEN_PATTERN, `$1 ${REDACTED}`)
    .replace(KEY_VALUE_SECRET_PATTERN, `$1$2${REDACTED}`)
    .replace(KNOWN_TOKEN_PREFIX_PATTERN, REDACTED)
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(PHONE_PATTERN, REDACTED);
}

/**
 * Deterministically maps an explicit category or sanitized error message to a normalized slug.
 */
export function normalizeErrorCategory(
  explicitCategory?: string | null,
  sanitizedMessage?: string | null
): string {
  const trimmedExplicit = explicitCategory?.trim();
  if (trimmedExplicit) {
    const slug = trimmedExplicit
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (slug.length > 0) {
      return slug;
    }
  }

  const text = (sanitizedMessage ?? '').toLowerCase();
  if (!text) {
    return 'general_failure';
  }

  if (/\b503\b|service unavailable/.test(text)) {
    return 'http_503';
  }
  if (/\b429\b|rate limit|too many requests/.test(text)) {
    return 'http_429';
  }
  if (/\b401\b|unauthorized/.test(text)) {
    return 'http_401';
  }
  if (/\b403\b|forbidden/.test(text)) {
    return 'http_403';
  }
  if (/\b50[024]\b|bad gateway|gateway timeout|internal server error/.test(text)) {
    return 'http_5xx';
  }
  if (/timeout|timed out|etimedout/.test(text)) {
    return 'timeout';
  }
  if (/econnrefused|econnreset|enotfound|network|socket/.test(text)) {
    return 'network_error';
  }
  if (/\b400\b|invalid|validation|bad request|malformed/.test(text)) {
    return 'validation_error';
  }

  return 'general_failure';
}
