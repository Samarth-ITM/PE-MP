import type { IncidentExplanation, IncidentType, SourcePlatform } from '../types/monitoring.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';

/**
 * Plain-language building blocks shared by the deterministic fallback, the AI validator,
 * and the Telegram alert. Facts (names, counts, times, retry state) never come from here:
 * this module only explains what an error category usually means and what is safe to check.
 */

export interface ExplanationContext {
  sourcePlatform: SourcePlatform;
  workflowName: string;
  incidentType: IncidentType;
  errorCategory: string;
  failedStep: string | null;
  sanitizedDiagnosticError: string | null;
  delayThresholdSeconds?: number;
}

const MAX_FIELD_LENGTH = 400;
const MAX_STEP_LENGTH = 300;
const MAX_ERROR_SNIPPET = 160;

export function platformLabel(platform: SourcePlatform): string {
  return platform === 'zapier' ? 'Zapier' : 'n8n';
}

/** Removes control characters, collapses whitespace, redacts secrets, and caps length. */
export function cleanText(raw: string, maxLength: number = MAX_FIELD_LENGTH): string {
  const collapsed = raw
    // Control characters, plus invisible/bidirectional marks that can disguise text.
    .replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const redacted = sanitizeDiagnosticText(collapsed);
  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, maxLength - 3).trimEnd()}...`;
}

function stepPhrase(failedStep: string | null, fallback: string): string {
  return failedStep ? `the "${cleanText(failedStep, 80)}" step` : fallback;
}

interface CategoryGuide {
  issue: string;
  check: (platform: string, step: string, item: string) => string;
}

const CATEGORY_GUIDES: Record<string, CategoryGuide> = {
  http_503: {
    issue:
      'An external service the automation depends on was temporarily unavailable. It answered "Service Unavailable" (HTTP 503).',
    check: (p, step, w) =>
      `Open the ${w} in ${p} and look at ${step}. Check whether that service is having an outage, then run it again once it is back.`,
  },
  http_5xx: {
    issue:
      'An external service the automation depends on had an internal problem and returned a server error (HTTP 5xx).',
    check: (p, step, w) =>
      `Open the ${w} in ${p} and look at ${step}. Check the service's status page, then run the workflow again once it is working.`,
  },
  http_429: {
    issue:
      'An external service refused the request because too many requests were sent in a short time (rate limit, HTTP 429).',
    check: (p, step, w) =>
      `In ${p}, reduce how often this ${w} runs or add a short wait before ${step}, then try again later.`,
  },
  http_401: {
    issue:
      'An external service did not accept the login details the automation used (HTTP 401 Unauthorized).',
    check: (p, step, w) =>
      `In ${p}, open the account connection (credential) used by ${step} and reconnect it. The login may have expired or been changed.`,
  },
  http_403: {
    issue:
      'The connected account is not allowed to do what the automation asked (HTTP 403 Forbidden).',
    check: (p, step, w) =>
      `In ${p}, check that the account used by ${step} still has access to the file, folder, channel, or record it works with.`,
  },
  timeout: {
    issue: 'A step waited too long for a response and was stopped (timeout).',
    check: (p, step, w) =>
      `Open the ${w} in ${p} and check ${step}. Confirm the service it calls is online; if it is usually slow, increase that step's timeout.`,
  },
  network_error: {
    issue: 'The automation could not connect to an external service (network error).',
    check: (p, step, w) =>
      `Open the ${w} in ${p} and check that the address used by ${step} is correct and that the service is online.`,
  },
  validation_error: {
    issue: 'The data the automation sent was rejected as invalid or incomplete.',
    check: (p, step, w) =>
      `Open the failed run in ${p} and compare the data going into ${step} with what the service expects. Missing or wrongly formatted fields are a common cause.`,
  },
};

const GENERAL_GUIDE: CategoryGuide = {
  issue: 'The automation stopped with an error.',
  check: (p, step, w) =>
    `Open the failed run in ${p} to see the full error message for ${step}, and correct the setting or data it points to.`,
};

const PROBLEM_TITLES: Record<string, string> = {
  http_503: 'External service unavailable',
  http_5xx: 'External service error',
  http_429: 'Too many requests (rate limit)',
  http_401: 'Login details rejected',
  http_403: 'Permission denied',
  timeout: 'A step timed out',
  network_error: 'Could not connect to a service',
  validation_error: 'Data was rejected',
};

/** Short human title for a problem; mirrors the dashboard wording. */
export function problemTitle(incidentType: IncidentType, errorCategory: string): string {
  if (incidentType === 'DELAY') return 'Running slower than expected';
  return PROBLEM_TITLES[errorCategory] ?? 'The automation stopped with an error';
}

/** What each platform calls a workflow. */
export function workflowNoun(platform: SourcePlatform): string {
  return platform === 'zapier' ? 'Zap' : 'workflow';
}

export function describeErrorCategory(errorCategory: string): string {
  return (CATEGORY_GUIDES[errorCategory] ?? GENERAL_GUIDE).issue;
}

/**
 * Builds a useful, deterministic explanation without any AI provider.
 */
export function buildRuleBasedExplanation(ctx: ExplanationContext): IncidentExplanation {
  const platform = platformLabel(ctx.sourcePlatform);
  const errorSnippet = ctx.sanitizedDiagnosticError
    ? cleanText(ctx.sanitizedDiagnosticError, MAX_ERROR_SNIPPET)
    : null;

  if (ctx.incidentType === 'DELAY') {
    const minutes = ctx.delayThresholdSeconds
      ? Math.max(1, Math.round(ctx.delayThresholdSeconds / 60))
      : null;
    const limit = minutes ? ` (the limit is ${minutes} minute${minutes === 1 ? '' : 's'})` : '';
    return {
      whatHappened: cleanText(
        `The automation was delayed: a run took longer than expected to finish${limit}, or has not reported finishing yet.`
      ),
      impact: 'Results from this automation may arrive late or not at all for the delayed run.',
      nextSteps: [
        cleanText(
          `Open the ${workflowNoun(ctx.sourcePlatform)} in ${platform} and check whether the run is stuck on ${stepPhrase(ctx.failedStep, 'a step')}, for example waiting for an external service.`,
          MAX_STEP_LENGTH
        ),
      ],
      uncertainty: null,
      source: 'RULES',
    };
  }

  const guide = CATEGORY_GUIDES[ctx.errorCategory] ?? GENERAL_GUIDE;
  const where = ctx.failedStep ? ` It failed at the "${cleanText(ctx.failedStep, 80)}" step.` : '';
  const reported = errorSnippet ? ` Error reported: "${errorSnippet}"` : '';
  const genericStep = guide === GENERAL_GUIDE ? 'the step that failed' : 'the step that calls that service';

  return {
    whatHappened: cleanText(`${guide.issue}${where}${reported}`),
    impact:
      'The failed runs did not finish, so anything this automation normally creates, updates, or sends during those runs may be missing.',
    nextSteps: [cleanText(guide.check(platform, stepPhrase(ctx.failedStep, genericStep), workflowNoun(ctx.sourcePlatform)), MAX_STEP_LENGTH)],
    uncertainty: errorSnippet
      ? null
      : 'No error message was included in the event, so the exact cause is unknown.',
    source: 'RULES',
  };
}

// Phrases where the model claims it acted or looked at the user's account. The app never lets
// AI perform actions, so such claims are false and the output is rejected.
const FALSE_ACTION_CLAIM =
  /\b(?:I|we)\s+(?:have\s+|'ve\s+)?(?:checked|inspected|looked|reviewed|fixed|restarted|retried|re-ran|resolved|updated|changed|reconnected|accessed|logged)\b|\b(?:has|have)\s+(?:already\s+)?been\s+(?:fixed|resolved|restarted|retried)\b|\bissue is (?:now )?(?:fixed|resolved)\b/i;

const RECOVERY_CLAIM = /\b(?:has|have|is|are)\s+(?:now\s+|already\s+)?(?:recovered|back online|back up|working again|running again)\b/gi;
// Advice such as "check whether the service is back online" or "wait until it is working again" is not a claim.
const CONDITIONAL_LEAD = /\b(?:if|whether|once|until|when|after|unless|confirm|verify|check|see|make sure|ensure)\b[^.!?]{0,40}$/i;

function claimsRecovery(text: string): boolean {
  for (const match of text.matchAll(RECOVERY_CLAIM)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 60), match.index ?? 0);
    if (!CONDITIONAL_LEAD.test(before)) return true;
  }
  return false;
}
// The secret must be what is being shared (at most three words in between), so
// "the Send Email step's saved credentials" is not mistaken for advice to send them.
const SECRET_WORD = String.raw`(?:passwords?|api[ _-]?keys?|tokens?|secrets?|credentials?|login details)`;
const UNSAFE_ADVICE = new RegExp(
  String.raw`\b(?:share|send|paste|post|email|give|forward)\s+(?:[\w'-]+\s+){0,3}?${SECRET_WORD}\b` +
    String.raw`|\b(?:disable|turn off|remove|bypass)\b.{0,25}\b(?:ssl|tls|security|authentication|2fa|two-factor|firewall|verification)\b` +
    String.raw`|\b(?:delete|erase|wipe|drop|purge)\b.{0,30}\b(?:workflows?|automations?|zaps?|data|records?|rows?|files?|accounts?|database|history|executions?|tables?|sheets?|contacts?|emails?|messages?|everything|all)\b`,
  'i'
);

/** Replaces user-chosen names (which may contain words like "Send") before safety checks. */
function withoutKnownNames(text: string, ctx: ExplanationContext): string {
  let out = text;
  for (const name of [ctx.failedStep, ctx.workflowName]) {
    if (name && name.trim().length > 1) out = out.split(name.trim()).join('NAMED_ITEM');
  }
  return out;
}

const QUOTED_STEP = /["\u201C\u2018']([^"\u201D\u2019']{2,80})["\u201D\u2019']\s+(?:step|node|action)\b/gi;
const STATUS_CODE = /\b(?:HTTP|status(?:\s+code)?|error(?:\s+code)?|code)\s*[:#]?\s*([1-5]\d{2})\b/gi;

/**
 * Returns a reason when AI text makes a claim the evidence does not support:
 * actions it did not take, a recovery the app has not verified, a step or status
 * code that was never reported, or unsafe advice. Such output is discarded.
 */
export function findUnsupportedClaim(text: string, ctx: ExplanationContext): string | null {
  if (FALSE_ACTION_CLAIM.test(text)) return 'claims an action was taken';
  if (claimsRecovery(text)) return 'claims recovery';
  if (UNSAFE_ADVICE.test(withoutKnownNames(text, ctx))) return 'unsafe advice';

  const evidence = `${ctx.errorCategory} ${ctx.sanitizedDiagnosticError ?? ''}`;
  for (const match of text.matchAll(STATUS_CODE)) {
    const code = match[1];
    const familyOk = ctx.errorCategory === 'http_5xx' && code.startsWith('5');
    if (!evidence.includes(code) && !familyOk) return `status code ${code} not in evidence`;
  }

  const known = ctx.failedStep?.trim().toLowerCase() ?? null;
  for (const match of text.matchAll(QUOTED_STEP)) {
    const named = match[1].trim().toLowerCase();
    if (!known || (named !== known && !known.includes(named) && !named.includes(known))) {
      return 'names a step that was not reported';
    }
  }
  return null;
}

function readField(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = cleanText(value, maxLength);
  return cleaned.length > 0 ? cleaned : null;
}

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fence ? fence[1] : trimmed;
}

/**
 * Validates untrusted AI output. Accepts the structured JSON contract, or a short plain-text
 * explanation (paired with rule-based next steps). Returns null when output must be discarded.
 */
export function parseAiExplanation(
  raw: string,
  ctx: ExplanationContext
): IncidentExplanation | null {
  const text = stripCodeFence(raw);
  if (text.length === 0) {
    return null;
  }

  const rules = buildRuleBasedExplanation(ctx);

  if (text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const whatHappened = readField(obj.whatHappened, MAX_FIELD_LENGTH);
    const impact = readField(obj.impact, MAX_FIELD_LENGTH);
    const nextSteps = Array.isArray(obj.nextSteps)
      ? obj.nextSteps
          .map((s) => readField(s, MAX_STEP_LENGTH))
          .filter((s): s is string => s !== null)
          .slice(0, 2)
      : [];
    const uncertainty =
      obj.uncertainty === null || obj.uncertainty === undefined
        ? null
        : readField(obj.uncertainty, 200);

    if (!whatHappened || !impact || nextSteps.length === 0) {
      return null;
    }
    const combined = [whatHappened, impact, ...nextSteps, uncertainty ?? ''].join(' ');
    if (findUnsupportedClaim(combined, ctx)) {
      return null;
    }
    return { whatHappened, impact, nextSteps, uncertainty, source: 'AI' };
  }

  // Plain prose: only accept a short explanation; anything resembling markup or a data dump is rejected.
  if (/^[[<`#]/.test(text)) {
    return null;
  }
  const whatHappened = readField(text, MAX_FIELD_LENGTH);
  if (!whatHappened || findUnsupportedClaim(whatHappened, ctx)) {
    return null;
  }
  return {
    whatHappened,
    impact: rules.impact,
    nextSteps: rules.nextSteps,
    uncertainty: null,
    source: 'AI',
    stepsSource: 'RULES',
  };
}

/** Safely reads a stored explanation JSON column. */
export function readStoredExplanation(raw: string | null): IncidentExplanation | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<IncidentExplanation>;
    if (
      typeof parsed.whatHappened !== 'string' ||
      typeof parsed.impact !== 'string' ||
      !Array.isArray(parsed.nextSteps)
    ) {
      return null;
    }
    return {
      whatHappened: cleanText(parsed.whatHappened),
      impact: cleanText(parsed.impact),
      nextSteps: parsed.nextSteps
        .filter((s): s is string => typeof s === 'string')
        .map((s) => cleanText(s, MAX_STEP_LENGTH))
        .slice(0, 2),
      uncertainty: typeof parsed.uncertainty === 'string' ? cleanText(parsed.uncertainty, 200) : null,
      source: parsed.source === 'AI' ? 'AI' : 'RULES',
      ...(parsed.stepsSource === 'RULES' ? { stepsSource: 'RULES' as const } : {}),
    };
  } catch {
    return null;
  }
}
