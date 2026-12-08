import type {
  ExecutionStatus,
  IncidentListItem,
  RetryStateRecord,
  SourcePlatform,
  WorkflowHealthStatus,
  WorkflowOverviewItem,
} from '../types/api.ts';

/**
 * Plain-language labels for technical status values. The raw values stay visible in
 * "Technical details" sections for support and debugging.
 */

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'info';

export function platformName(platform: SourcePlatform): string {
  return platform === 'zapier' ? 'Zapier' : 'n8n';
}

export function workflowNoun(platform: SourcePlatform): string {
  return platform === 'zapier' ? 'Zap' : 'workflow';
}

export function healthLabel(status: WorkflowHealthStatus): { label: string; tone: Tone } {
  switch (status) {
    case 'HEALTHY':
      return { label: 'Working normally', tone: 'ok' };
    case 'DEGRADED':
      return { label: 'Needs attention', tone: 'warn' };
    case 'CRITICAL':
      return { label: 'Failing', tone: 'bad' };
    default:
      return { label: 'Not enough data yet', tone: 'neutral' };
  }
}

export interface WorkflowState {
  label: string;
  tone: Tone;
  /** True when the user should act: an open problem, or it is still failing. */
  attention: boolean;
  /** Lower sorts first. */
  rank: number;
}

/**
 * The status a person sees for an automation. The success rate alone lags behind
 * reality (old failures stay in the window), so a verified recovery — latest run
 * succeeded and nothing is open — is shown as "Working again", not "Failing".
 */
export function workflowState(wf: WorkflowOverviewItem): WorkflowState {
  const openProblems = wf.activeCriticalIncidents + wf.activeDegradedIncidents;
  const lowRate = wf.healthStatus === 'DEGRADED' || wf.healthStatus === 'CRITICAL';
  if (openProblems > 0) {
    return wf.healthStatus === 'CRITICAL' || wf.activeCriticalIncidents > 0
      ? { label: 'Failing', tone: 'bad', attention: true, rank: 0 }
      : { label: 'Needs attention', tone: 'warn', attention: true, rank: 1 };
  }
  if (lowRate && wf.latestExecutionStatus === 'SUCCESS' && !wf.latestExecutionDelayed) {
    return { label: 'Working again', tone: 'info', attention: false, rank: 2 };
  }
  if (lowRate) {
    const h = healthLabel(wf.healthStatus);
    return { ...h, attention: true, rank: wf.healthStatus === 'CRITICAL' ? 0 : 1 };
  }
  return { ...healthLabel(wf.healthStatus), attention: false, rank: wf.healthStatus === 'UNKNOWN' ? 3 : 4 };
}

export function needsAttention(wf: WorkflowOverviewItem): boolean {
  return workflowState(wf).attention;
}

/** One sentence explaining why a workflow has its health label. */
export function healthReason(wf: WorkflowOverviewItem): string {
  const openProblems = wf.activeCriticalIncidents + wf.activeDegradedIncidents;
  const runs =
    wf.evaluatedExecutions > 0
      ? `${wf.successfulExecutions} of the last ${wf.evaluatedExecutions} finished runs succeeded`
      : 'No finished runs have been reported yet';
  if (wf.healthStatus === 'UNKNOWN') {
    return `${runs}, so the monitor cannot judge its health yet.`;
  }
  if (wf.healthStatus === 'HEALTHY') {
    return `${runs} and there are no open problems.`;
  }
  const state = workflowState(wf);
  if (state.label === 'Working again') {
    return `The latest run succeeded and there are no open problems. ${runs}; older failures stay in this count until newer runs replace them.`;
  }
  const problemText =
    openProblems > 0 ? `${openProblems} open problem${openProblems === 1 ? '' : 's'}` : null;
  const lowRate =
    wf.successRate !== null && wf.successRate < 95 ? `${runs} (${wf.successRate}%)` : null;
  const reasons = [problemText, lowRate].filter(Boolean).join(', and ');
  return `Marked "${state.label.toLowerCase()}" because of ${reasons || 'recent failures'}.`;
}

export function runResultLabel(
  status: ExecutionStatus | null,
  delayed?: boolean | null
): { label: string; tone: Tone } {
  switch (status) {
    case 'SUCCESS':
      return delayed ? { label: 'Succeeded (slow)', tone: 'warn' } : { label: 'Succeeded', tone: 'ok' };
    case 'FAILED':
      return { label: 'Failed', tone: 'bad' };
    case 'RUNNING':
      return delayed ? { label: 'Running late', tone: 'warn' } : { label: 'Running', tone: 'info' };
    case 'DELAYED':
      return { label: 'Running late', tone: 'warn' };
    default:
      return { label: 'No runs yet', tone: 'neutral' };
  }
}

const CATEGORY_TITLES: Record<string, string> = {
  http_503: 'External service unavailable',
  http_5xx: 'External service error',
  http_429: 'Too many requests (rate limit)',
  http_401: 'Login details rejected',
  http_403: 'Permission denied',
  timeout: 'A step timed out',
  network_error: 'Could not connect to a service',
  validation_error: 'Data was rejected',
};

/** Short, human title for an incident, e.g. "External service unavailable". */
export function incidentTitle(incident: Pick<IncidentListItem, 'incidentType' | 'errorCategory'>): string {
  if (incident.incidentType === 'DELAY') {
    return 'Running slower than expected';
  }
  return CATEGORY_TITLES[incident.errorCategory] ?? 'The automation stopped with an error';
}

export function urgencyLabel(incident: Pick<IncidentListItem, 'severity' | 'incidentType'>): {
  label: string;
  tone: Tone;
} {
  if (incident.severity === 'CRITICAL') {
    return { label: 'High urgency', tone: 'bad' };
  }
  return { label: 'Medium urgency', tone: 'warn' };
}

export function incidentStateLabel(
  incident: Pick<IncidentListItem, 'status' | 'resolutionMethod'>
): { label: string; tone: Tone } {
  switch (incident.status) {
    case 'OPEN':
      return { label: 'Open', tone: 'bad' };
    case 'ACKNOWLEDGED':
      return { label: 'Seen, still open', tone: 'warn' };
    default:
      return incident.resolutionMethod === 'AUTOMATIC_RECOVERY'
        ? { label: 'Fixed (confirmed by a successful run)', tone: 'ok' }
        : { label: 'Closed by hand', tone: 'neutral' };
  }
}

export function isOpen(incident: Pick<IncidentListItem, 'status'>): boolean {
  return incident.status !== 'RESOLVED';
}

/**
 * Plain description of automatic retries. A retry that was scheduled or sent is never described
 * as a fix; only a successful run confirms recovery.
 */
export function retryDescription(
  retry: RetryStateRecord | null,
  platform: SourcePlatform,
  formatTime: (iso: string | null) => string
): { headline: string; detail: string; tone: Tone } {
  const p = platformName(platform);
  if (!retry) {
    return {
      headline: 'No automatic retry',
      detail: 'The monitor has not planned any automatic retry for this problem.',
      tone: 'neutral',
    };
  }
  switch (retry.status) {
    case 'SCHEDULED':
      return {
        headline: 'Retry scheduled',
        detail: `The monitor will ask ${p} to run it again at ${formatTime(retry.scheduledRetryAt)} (try ${retry.attemptCount + 1} of ${retry.maxAttempts}). This is not a fix by itself.`,
        tone: 'info',
      };
    case 'PENDING':
    case 'DISPATCHED':
      return {
        headline: 'Retry request sent',
        detail: `The monitor asked ${p} to run it again (try ${retry.attemptCount} of ${retry.maxAttempts}). That does not mean it worked: the problem closes only when a successful run is reported.`,
        tone: 'info',
      };
    case 'SUCCEEDED':
      return {
        headline: 'A later run succeeded',
        detail: 'A successful run was reported after the failure.',
        tone: 'ok',
      };
    case 'EXHAUSTED':
      return {
        headline: 'Automatic retries used up',
        detail: `The monitor used all ${retry.maxAttempts} automatic retry attempts (see each try below) and no successful run was reported. You need to fix this manually.`,
        tone: 'bad',
      };
    case 'NON_RETRYABLE':
      return {
        headline: 'Not retried automatically',
        detail: 'This kind of error (for example, a login or data problem) would likely fail the same way again, so it is not retried.',
        tone: 'neutral',
      };
    case 'NO_CALLBACK':
      return {
        headline: platform === 'zapier' ? 'Automatic retry not available' : 'Automatic retry not set up',
        detail:
          platform === 'zapier'
            ? 'Zapier cannot re-run a failed Zap run from outside, so the monitor did not retry it. Re-run it in Zapier if needed; the problem closes when a successful run is reported.'
            : `No retry address is configured for this ${workflowNoun(platform)}, so the monitor cannot ask ${p} to run it again. See Setup.`,
        tone: 'neutral',
      };
    case 'CANCELLED':
      return {
        headline: 'Retries stopped',
        detail: 'The problem was closed, so any retries not yet sent were cancelled.',
        tone: 'neutral',
      };
    default:
      return { headline: retry.status, detail: '', tone: 'neutral' };
  }
}
