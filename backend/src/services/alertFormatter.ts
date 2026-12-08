import type {
  IncidentExplanation,
  IncidentRecord,
  RetryStateRecord,
  WorkflowRecord,
} from '../types/monitoring.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import { cleanText, platformLabel, problemTitle } from './incidentExplainer.js';
import {
  incidentUrl,
  isPublicHttpsUrl,
  platformLinkLabel,
  platformRunUrl,
  type LinkButton,
} from './links.js';

export type AlertTriggerReason =
  | 'delay_threshold_exceeded'
  | 'severity_escalation'
  | 'critical_incident'
  | 'retries_exhausted'
  | 'verified_recovery';

export type AlertRetrySnapshot = Pick<
  RetryStateRecord,
  'status' | 'scheduledRetryAt' | 'attemptCount' | 'maxAttempts'
>;

export interface AlertMessageContext {
  incident: IncidentRecord;
  workflow: WorkflowRecord;
  explanation: IncidentExplanation;
  retryState: AlertRetrySnapshot | null;
  triggerReason: AlertTriggerReason;
  timeZone?: string;
  dashboardUrl?: string | null;
  n8nBaseUrl?: string | null;
  /** The platform's id for the run that triggered this alert, used to link to it. */
  externalExecutionId?: string | null;
}

export interface RecoveryMessageContext {
  incident: IncidentRecord;
  workflow: WorkflowRecord;
  recoveredAt: string;
  timeZone?: string;
  dashboardUrl?: string | null;
  n8nBaseUrl?: string | null;
  externalExecutionId?: string | null;
}

/** Telegram rejects messages over 4096 characters. */
const MAX_MESSAGE_LENGTH = 4000;

/** Formats an ISO time for people, e.g. "8 Dec 2026, 14:05 UTC". */
export function formatHumanTime(iso: string | null, timeZone: string = 'UTC'): string {
  if (!iso) {
    return 'unknown';
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return 'unknown';
  }
  const formatted = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
    timeZoneName: 'short',
  }).format(new Date(ms));
  // Node prints India time as "GMT+5:30"; people reading the alert expect "IST".
  return KOLKATA_ZONES.has(timeZone) ? formatted.replace(/GMT\+5:30$/, 'IST') : formatted;
}

const KOLKATA_ZONES = new Set(['Asia/Kolkata', 'Asia/Calcutta']);

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function finish(lines: string[]): string {
  const text = sanitizeDiagnosticText(lines.join('\n'));
  return text.length <= MAX_MESSAGE_LENGTH ? text : `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
}

const DIVIDER = '━━━━━━━━━━━━━━━━━━';

/** Short time span for one line, e.g. "8 Dec 2026, 17:31 → 17:42 IST". */
export function formatSpan(fromIso: string | null, toIso: string | null, timeZone: string = 'UTC'): string {
  const from = formatHumanTime(fromIso, timeZone);
  const to = formatHumanTime(toIso, timeZone);
  if (from === to) return from;
  const [fromDate, fromRest] = splitDate(from);
  const [toDate, toRest] = splitDate(to);
  if (fromDate && fromDate === toDate) {
    const zone = toRest.split(' ').slice(1).join(' ');
    return `${fromDate}, ${fromRest.split(' ')[0]} → ${toRest.split(' ')[0]}${zone ? ` ${zone}` : ''}`;
  }
  return `${from} → ${to}`;
}

function splitDate(text: string): [string, string] {
  const i = text.lastIndexOf(', ');
  return i === -1 ? ['', text] : [text.slice(0, i), text.slice(i + 2)];
}

function linkLines(
  incidentId: number,
  platform: WorkflowRecord['sourcePlatform'],
  links: { dashboard: string | null; run: string | null }
): string[] {
  const out = [
    links.dashboard
      ? `🔎 Full details: ${links.dashboard}`
      : `🔎 Full details: open problem #${incidentId} in your monitor dashboard`,
  ];
  if (links.run) out.push(`⚙️ ${platformLinkLabel(platform)}: ${links.run}`);
  return out;
}

function buttonsFor(
  platform: WorkflowRecord['sourcePlatform'],
  links: { dashboard: string | null; run: string | null }
): LinkButton[] {
  const buttons: LinkButton[] = [];
  if (isPublicHttpsUrl(links.dashboard)) buttons.push({ text: '🔎 Open problem', url: links.dashboard as string });
  if (isPublicHttpsUrl(links.run)) buttons.push({ text: platform === 'n8n' ? '⚙️ Open in n8n' : '⚙️ Open Zapier', url: links.run as string });
  return buttons;
}

function alertLinks(ctx: AlertMessageContext | RecoveryMessageContext) {
  const settings = { dashboardUrl: ctx.dashboardUrl, n8nBaseUrl: ctx.n8nBaseUrl };
  return {
    dashboard: incidentUrl(settings, ctx.incident.id),
    run: platformRunUrl(settings, ctx.workflow.sourcePlatform, ctx.workflow.externalWorkflowId, ctx.externalExecutionId),
  };
}

/** Tap-to-open buttons shown under an alert (only for public https links). */
export function alertButtons(ctx: AlertMessageContext | RecoveryMessageContext): LinkButton[] {
  return buttonsFor(ctx.workflow.sourcePlatform, alertLinks(ctx));
}

function headline(ctx: AlertMessageContext): string {
  if (ctx.incident.incidentType === 'DELAY') {
    return 'Workflow is running late';
  }
  if (ctx.triggerReason === 'retries_exhausted') {
    return 'Workflow is still failing after automatic retries';
  }
  return 'Workflow needs attention';
}

function urgency(ctx: AlertMessageContext): string {
  if (ctx.incident.incidentType === 'DELAY') {
    return 'Medium - a run is slower than expected';
  }
  if (ctx.triggerReason === 'retries_exhausted') {
    return 'High - automatic retries did not fix it';
  }
  if (ctx.incident.severity === 'CRITICAL') {
    return 'High - it failed repeatedly in a short time';
  }
  return 'Medium - it has failed, but not repeatedly yet';
}

/** Current incident state only (open / seen / closed), from stored data. */
export function stateLine(incident: Pick<IncidentRecord, 'status' | 'resolutionMethod'>): string {
  if (incident.status === 'RESOLVED') {
    return incident.resolutionMethod === 'AUTOMATIC_RECOVERY'
      ? 'Closed - confirmed fixed by a successful run.'
      : 'Closed by hand - not confirmed by a successful run.';
  }
  return incident.status === 'ACKNOWLEDGED'
    ? 'Open - marked as seen by your team, not fixed yet.'
    : 'Open - not fixed yet.';
}

/** Retry status only. A scheduled or sent retry is never described as a fix. */
export function retryLine(
  retryState: AlertRetrySnapshot | null,
  platform: string,
  timeZone: string = 'UTC'
): string {
  switch (retryState?.status) {
    case 'SCHEDULED':
      return `Scheduled for ${formatHumanTime(retryState.scheduledRetryAt, timeZone)} (try ${retryState.attemptCount + 1} of ${retryState.maxAttempts}). A retry is not a fix.`;
    case 'PENDING':
    case 'DISPATCHED':
      return `Retry request sent to ${platform} (try ${retryState.attemptCount} of ${retryState.maxAttempts}). That alone does not mean it worked.`;
    case 'EXHAUSTED':
      return retryState.maxAttempts === 1
        ? 'The automatic retry was used without success. Manual action is needed.'
        : `All ${retryState.maxAttempts} automatic retries were used without success. Manual action is needed.`;
    case 'NON_RETRYABLE':
      return 'Not retried automatically: this kind of error would likely fail the same way again.';
    case 'NO_CALLBACK':
      return 'Automatic retry is not set up for this workflow.';
    case 'CANCELLED':
      return 'Cancelled because the problem was closed.';
    case 'SUCCEEDED':
      return 'A later run succeeded.';
    default:
      return 'None planned.';
  }
}

/** Whether recovery is verified. Only a successful run counts. */
export function recoveryLine(incident: Pick<IncidentRecord, 'status' | 'resolutionMethod'>): string {
  if (incident.status === 'RESOLVED' && incident.resolutionMethod === 'AUTOMATIC_RECOVERY') {
    return 'Yes - a successful run was recorded.';
  }
  return 'Not yet - no successful run has been recorded since this started.';
}

/** Combined one-line summary (kept for callers that want a single sentence). */
export function describeIncidentState(
  incident: Pick<IncidentRecord, 'status'> & Partial<Pick<IncidentRecord, 'resolutionMethod'>>,
  retryState: AlertRetrySnapshot | null,
  platform: string,
  timeZone: string = 'UTC'
): string {
  const full = { status: incident.status, resolutionMethod: incident.resolutionMethod ?? null };
  if (incident.status === 'RESOLVED') {
    return stateLine(full);
  }
  return `${stateLine(full)} Retries: ${retryLine(retryState, platform, timeZone)} No successful recovery has been confirmed yet.`;
}

/** Avoids "What this means: This means ..." when the explanation repeats the label. */
function withoutLeadIn(text: string): string {
  const trimmed = text.replace(/^(?:this|it)\s+means(?:\s+that)?[:,]?\s+/i, '');
  return trimmed.length > 0 ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : text;
}

function alertTitle(ctx: AlertMessageContext): string {
  if (ctx.incident.incidentType === 'DELAY') return '🐢 RUNNING LATE · check it soon';
  if (ctx.triggerReason === 'retries_exhausted') return '🔴 STILL FAILING · retries did not fix it';
  return '🚨 WORKFLOW FAILED · needs you';
}

function tldr(ctx: AlertMessageContext, platform: string): string {
  const { incident, workflow } = ctx;
  const name = `"${cleanText(workflow.name, 80)}" (${platform})`;
  if (incident.incidentType === 'DELAY') {
    return `${name} is running slower than expected (${plural(incident.failureCount, 'slow run')}). Not resolved yet.`;
  }
  const where = incident.failedStep ? ` at the "${cleanText(incident.failedStep, 60)}" step` : '';
  const times = incident.failureCount === 1 ? 'failed' : `failed ${incident.failureCount} times`;
  const retried = ctx.triggerReason === 'retries_exhausted' ? ', even after automatic retries' : '';
  return `${name} ${times}${where}${retried}. Not fixed yet.`;
}

/**
 * Builds a phone-friendly Telegram alert: a title, a one-line TL;DR, short labelled facts,
 * what to do next, status, and links. Divider lines and a #problemN tag keep separate
 * problems visually apart in the chat. Sent as plain text (no parse_mode), so names and
 * error text from workflows cannot inject formatting or links.
 */
export function formatTelegramAlertMessage(ctx: AlertMessageContext): string {
  const { incident, workflow, explanation } = ctx;
  const tz = ctx.timeZone ?? 'UTC';
  const platform = platformLabel(workflow.sourcePlatform);
  const isDelay = incident.incidentType === 'DELAY';
  const steps = explanation.nextSteps.slice(0, 3).map((step) => cleanText(step, 260)).filter(Boolean);
  const high = urgency(ctx).startsWith('High');

  const lines: string[] = [
    alertTitle(ctx),
    DIVIDER,
    `⚡ TL;DR: ${tldr(ctx, platform)}`,
    '',
    `🧩 Workflow: ${cleanText(workflow.name, 120)}`,
    `🔌 Platform: ${platform}`,
    `❗ Problem: ${problemTitle(incident.incidentType, incident.errorCategory)}`,
    `📍 Step: ${incident.failedStep ? cleanText(incident.failedStep, 80) : `not reported by ${platform}`}`,
    `${high ? '🔥' : '⚠️'} Urgency: ${urgency(ctx).replace(' - ', ' · ')}`,
    `🕒 Seen: ${formatSpan(incident.firstFailureAt, incident.latestFailureAt, tz)} · ${plural(incident.failureCount, isDelay ? 'slow run' : 'failure')}`,
    '',
    '💬 What happened',
    cleanText(explanation.whatHappened, 400),
    '',
    '📉 What it means',
    withoutLeadIn(cleanText(explanation.impact, 300)),
    '',
    '🛠 Do this next',
    ...steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    `🔁 Retry: ${retryLine(ctx.retryState, platform, tz)}`,
    `🩺 Fixed? ${incident.status === 'RESOLVED' ? recoveryLine(incident) : "Not yet. You'll get a ✅ message when a run succeeds."}`,
    '',
    ...linkLines(incident.id, workflow.sourcePlatform, alertLinks(ctx)),
    '🤖 Want an AI agent to fix it? Open the problem and press “Copy for AI agent”.',
  ];
  if (explanation.source === 'AI') {
    lines.push(`✍️ "What happened" was written by AI. Check it against the run in ${platform}.`);
  }
  lines.push(DIVIDER, `#problem${incident.id} · Reliability Monitor`);
  return finish(lines);
}

/** Sent once when a problem that was alerted is confirmed fixed by a successful run. */
export function formatRecoveryMessage(ctx: RecoveryMessageContext): string {
  const { incident, workflow } = ctx;
  const tz = ctx.timeZone ?? 'UTC';
  const isDelay = incident.incidentType === 'DELAY';
  const platform = platformLabel(workflow.sourcePlatform);
  return finish([
    '✅ FIXED · working again',
    DIVIDER,
    `⚡ TL;DR: "${cleanText(workflow.name, 80)}" (${platform}) ran successfully at ${formatHumanTime(ctx.recoveredAt, tz)}. Problem #${incident.id} closed automatically.`,
    '',
    `🧩 Workflow: ${cleanText(workflow.name, 120)}`,
    `🔌 Platform: ${platform}`,
    `❗ Was: ${problemTitle(incident.incidentType, incident.errorCategory)} · ${plural(incident.failureCount, isDelay ? 'slow run' : 'failure')}`,
    `🕒 Affected: ${formatSpan(incident.firstFailureAt, incident.latestFailureAt, tz)}`,
    `🩺 Recovered: Yes - a successful run was recorded at ${formatHumanTime(ctx.recoveredAt, tz)}.`,
    '',
    isDelay
      ? '👉 Nothing urgent. Results from the slow runs may have arrived late.'
      : '👉 Nothing urgent. Check whether anything the failed runs should have done still needs doing.',
    '',
    ...linkLines(incident.id, workflow.sourcePlatform, alertLinks(ctx)),
    DIVIDER,
    `#problem${incident.id} · Reliability Monitor`,
  ]);
}

export function formatTestMessage(): string {
  return [
    '🧪 TEST MESSAGE · no action needed',
    DIVIDER,
    '⚡ TL;DR: alerts from your Workflow Reliability Monitor will reach this chat.',
    '',
    '✅ Bot token works',
    '✅ This chat can receive messages',
    '😌 No workflow has failed. Sent from the Setup page.',
    DIVIDER,
    'Reliability Monitor',
  ].join('\n');
}
