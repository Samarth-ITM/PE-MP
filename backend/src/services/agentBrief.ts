import type { IncidentDetailsView } from '../types/monitoring.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import { formatHumanTime, retryLine, stateLine } from './alertFormatter.js';
import { cleanText, platformLabel, problemTitle } from './incidentExplainer.js';
import { incidentUrl, platformRunUrl, type LinkSettings } from './links.js';

export interface AgentIssue {
  id: number;
  title: string;
  status: string;
  severity: string | null;
  platform: string;
  workflow: { name: string; id: string };
  failedStep: string | null;
  failures: number;
  firstSeen: string;
  lastSeen: string;
  error: string | null;
  whatHappened: string | null;
  nextSteps: string[];
  explanationSource: 'AI' | 'RULES';
  retry: string;
  latestFailedRunId: string | null;
  links: { dashboard: string | null; platformRun: string | null };
  markdown: string;
}

const AGENT_RULES = [
  'You are helping fix an automation workflow that a reliability monitor reported as failing.',
  'Find the cause in the workflow named above, change only what is needed, then trigger one test run.',
  'The monitor closes this problem by itself when a successful run is reported. Do not claim it is fixed before that.',
  'Secrets were removed from the error text and appear as [REDACTED]. Never ask anyone to paste passwords, API keys or tokens into chat; use the platform\'s saved credentials instead.',
  'Do not delete or disable the workflow, its error handling, or its monitoring step.',
  'If you cannot open the platform yourself, reply with the exact change the person should make, step by step.',
];

/**
 * Turns one problem into a self-contained brief that a person can paste into an AI agent
 * (or an agent can fetch). Uses only stored, sanitized data.
 */
export function buildAgentIssue(details: IncidentDetailsView, links: LinkSettings, timeZone = 'UTC'): AgentIssue {
  const { incident } = details;
  const platform = platformLabel(incident.sourcePlatform);
  const latestFailed = details.relatedExecutions.find((e) => e.status === 'FAILED') ?? null;
  const dashboard = incidentUrl(links, incident.id);
  const platformRun = platformRunUrl(links, incident.sourcePlatform, incident.externalWorkflowId, latestFailed?.externalExecutionId);
  const explanation = incident.aiExplanation;
  const title = problemTitle(incident.incidentType, incident.errorCategory);
  const error = incident.sanitizedDiagnosticError ? sanitizeDiagnosticText(incident.sanitizedDiagnosticError) : null;
  const retry = retryLine(details.retryState, platform, timeZone);
  const nextSteps = (explanation?.nextSteps ?? []).map((s) => cleanText(s, 300)).filter(Boolean);
  const source: 'AI' | 'RULES' = incident.aiSummaryStatus === 'GENERATED' ? 'AI' : 'RULES';

  const md: string[] = [
    `# Problem #${incident.id}: ${title} — ${incident.status === 'RESOLVED' ? 'closed' : 'open'}`,
    '',
    `- **Platform:** ${platform}`,
    `- **Workflow:** "${cleanText(incident.workflowName, 120)}" (id \`${incident.externalWorkflowId}\`)`,
    `- **Failed step:** ${incident.failedStep ? `"${cleanText(incident.failedStep, 80)}"` : `not reported by ${platform}`}`,
    `- **Failures:** ${incident.failureCount} · first ${formatHumanTime(incident.firstFailureAt, timeZone)} · latest ${formatHumanTime(incident.latestFailureAt, timeZone)}`,
    `- **Status:** ${stateLine(incident)}`,
    `- **Retry:** ${retry}`,
  ];
  if (latestFailed) md.push(`- **Latest failed run id:** \`${latestFailed.externalExecutionId}\``);
  if (platformRun) md.push(`- **Open in ${platform}:** ${platformRun}`);
  if (dashboard) md.push(`- **Monitor page:** ${dashboard}`);
  md.push('', '## Error (secrets removed)', '', '```', error ?? 'No error text was reported.', '```');
  if (explanation?.whatHappened) {
    md.push('', `## What happened${source === 'AI' ? ' (written by AI, verify it)' : ''}`, '', cleanText(explanation.whatHappened, 600));
  }
  if (nextSteps.length) {
    md.push('', '## Suggested checks', '', ...nextSteps.map((s, i) => `${i + 1}. ${s}`));
  }
  md.push('', '## Instructions for the AI agent', '', ...AGENT_RULES.map((r) => `- ${r}`));

  return {
    id: incident.id,
    title,
    status: incident.status,
    severity: incident.severity,
    platform,
    workflow: { name: incident.workflowName, id: incident.externalWorkflowId },
    failedStep: incident.failedStep,
    failures: incident.failureCount,
    firstSeen: incident.firstFailureAt,
    lastSeen: incident.latestFailureAt,
    error,
    whatHappened: explanation?.whatHappened ?? null,
    nextSteps,
    explanationSource: source,
    retry,
    latestFailedRunId: latestFailed?.externalExecutionId ?? null,
    links: { dashboard, platformRun },
    markdown: sanitizeDiagnosticText(md.join('\n')),
  };
}

export function combineAgentIssues(issues: AgentIssue[]): string {
  if (issues.length === 0) {
    return '# Open problems\n\nNo open problems right now. Every monitored workflow is working.';
  }
  const bodies = issues.map((issue) => issue.markdown.replace(/\n## Instructions for the AI agent[\s\S]*$/, '').trim());
  const rules = ['## Instructions for the AI agent', '', ...AGENT_RULES.map((r) => `- ${r}`)].join('\n');
  return [`# Open problems (${issues.length})`, ...bodies, rules].join('\n\n---\n\n');
}
