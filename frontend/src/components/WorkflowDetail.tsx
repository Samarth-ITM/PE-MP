import type {
  ExecutionHistoryItem,
  IncidentDetailsView,
  IncidentListItem,
  WorkflowOverviewItem,
} from '../types/api.ts';
import { formatDurationMs, formatRelative, formatTimestamp } from '../utils/format.ts';
import {
  workflowState,
  healthReason,
  incidentStateLabel,
  incidentTitle,
  platformName,
  retryDescription,
  runResultLabel,
} from '../utils/plain.ts';
import { BackLink, EmptyState, Pill, PlatformTag } from './ui.tsx';

export interface WorkflowDetailProps {
  workflow: WorkflowOverviewItem;
  executions: ExecutionHistoryItem[];
  openIncidents: IncidentDetailsView[];
  /** Every problem recorded for this automation, open and closed. */
  pastIncidents?: IncidentListItem[];
  now: number;
}

interface CauseSummary {
  title: string;
  problems: number;
  failures: number;
  open: number;
  lastSeen: string;
  latestId: number;
}

/** Groups this automation's problems by cause so repeat offenders stand out. */
export function summarizeCauses(incidents: IncidentListItem[]): CauseSummary[] {
  const byCause = new Map<string, CauseSummary>();
  for (const incident of incidents) {
    const key = `${incident.incidentType}:${incident.errorCategory}`;
    const entry = byCause.get(key) ?? {
      title: incidentTitle(incident),
      problems: 0,
      failures: 0,
      open: 0,
      lastSeen: incident.latestFailureAt,
      latestId: incident.id,
    };
    entry.problems += 1;
    entry.failures += incident.failureCount;
    if (incident.status !== 'RESOLVED') entry.open += 1;
    if (incident.latestFailureAt >= entry.lastSeen) {
      entry.lastSeen = incident.latestFailureAt;
      entry.latestId = incident.id;
    }
    byCause.set(key, entry);
  }
  return [...byCause.values()].sort((a, b) => b.problems - a.problems || b.lastSeen.localeCompare(a.lastSeen));
}

function RecurringCauses({ incidents, now }: { incidents: IncidentListItem[]; now: number }) {
  const causes = summarizeCauses(incidents);
  return (
    <section className="section" aria-labelledby="causes-heading">
      <h3 id="causes-heading">Recurring causes</h3>
      {causes.length === 0 ? (
        <p className="muted">No problems recorded for this automation yet.</p>
      ) : (
        <ul className="simple-list">
          {causes.map((cause) => (
            <li key={cause.title}>
              <a href={`#/incidents/${cause.latestId}`}>{cause.title}</a>{' '}
              {cause.problems > 1 ? <Pill tone="warn">Came back {cause.problems} times</Pill> : <Pill tone="neutral">Once</Pill>}{' '}
              {cause.open > 0 ? <Pill tone="bad">Open</Pill> : <Pill tone="ok">Fixed</Pill>}
              <p className="muted small">
                {cause.failures} failed or slow {cause.failures === 1 ? 'run' : 'runs'} in total · last seen{' '}
                {formatRelative(cause.lastSeen, now)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RunRow({ exec, now }: { exec: ExecutionHistoryItem; now: number }) {
  const result = runResultLabel(exec.status, exec.isDelayed);
  return (
    <li className="run-row">
      <div className="run-main">
        <Pill tone={result.tone}>{result.label}</Pill>
        <time dateTime={exec.startedAt} title={formatTimestamp(exec.startedAt)}>
          {formatRelative(exec.startedAt, now)}
        </time>
        <span className="muted">took {formatDurationMs(exec.durationMs)}</span>
        {exec.isRetry ? <span className="muted">(automatic retry)</span> : null}
      </div>
      {exec.status === 'FAILED' || exec.failedStep ? (
        <p className="run-error">
          {exec.failedStep ? <>Step “{exec.failedStep}”: </> : null}
          {exec.sanitizedErrorMessage ?? 'No error message was reported.'}
        </p>
      ) : null}
    </li>
  );
}

/** Small visual of the most recent runs, oldest on the left. Text summary carries the meaning. */
function RunHistoryStrip({ executions }: { executions: ExecutionHistoryItem[] }) {
  const recent = executions.slice(0, 20).reverse();
  if (recent.length === 0) return null;
  const ok = recent.filter((e) => e.status === 'SUCCESS' && !e.isDelayed).length;
  const failed = recent.filter((e) => e.status === 'FAILED').length;
  const other = recent.length - ok - failed;
  return (
    <figure className="run-strip">
      <div className="run-strip-cells" aria-hidden="true">
        {recent.map((e) => (
          <span
            key={e.id}
            className={`run-cell run-${runResultLabel(e.status, e.isDelayed).tone}`}
            title={`${runResultLabel(e.status, e.isDelayed).label} · ${formatTimestamp(e.startedAt)}`}
          />
        ))}
      </div>
      <figcaption className="muted small">
        Last {recent.length} run{recent.length === 1 ? '' : 's'} (oldest → newest): {ok} succeeded, {failed} failed
        {other > 0 ? `, ${other} slow or still running` : ''}.
      </figcaption>
    </figure>
  );
}

export function WorkflowDetail({ workflow, executions, openIncidents, pastIncidents = [], now }: WorkflowDetailProps) {
  const health = workflowState(workflow);
  const latest = runResultLabel(workflow.latestExecutionStatus, workflow.latestExecutionDelayed);

  return (
    <article className="page" aria-labelledby="workflow-heading">
      <BackLink />
      <header className="page-header">
        <p className="eyebrow">Automation</p>
        <h2 id="workflow-heading" className="wf-name">
          {workflow.workflowName}
        </h2>
        <div className="pill-row">
          <PlatformTag platform={workflow.sourcePlatform} />
          <Pill tone={health.tone}>{health.label}</Pill>
        </div>
        <p className="lead">{healthReason(workflow)}</p>
      </header>

      <div className="two-col">
        <section className="card" aria-labelledby="latest-heading">
          <h3 id="latest-heading">Latest run</h3>
          <RunHistoryStrip executions={executions} />
          <p>
            <Pill tone={latest.tone}>{latest.label}</Pill>{' '}
            {workflow.latestExecutionAt ? (
              <span>
                {formatRelative(workflow.latestExecutionAt, now)} ({formatTimestamp(workflow.latestExecutionAt)})
              </span>
            ) : null}
          </p>
        </section>

        <section className="card" aria-labelledby="open-heading">
          <h3 id="open-heading">Open problems</h3>
          {openIncidents.length === 0 ? (
            <p className="muted">No open problems for this automation.</p>
          ) : (
            <ul className="simple-list">
              {openIncidents.map(({ incident, retryState }) => {
                const retry = retryDescription(retryState, incident.sourcePlatform, formatTimestamp);
                const state = incidentStateLabel(incident);
                return (
                  <li key={incident.id}>
                    <a href={`#/incidents/${incident.id}`}>{incidentTitle(incident)}</a>{' '}
                    <Pill tone={state.tone}>{state.label}</Pill>
                    <p className="muted small">
                      {retry.headline}
                      {retryState?.status === 'SCHEDULED'
                        ? ` for ${formatTimestamp(retryState.scheduledRetryAt)}`
                        : ''}
                      .
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <RecurringCauses incidents={pastIncidents} now={now} />

      <section className="section" aria-labelledby="runs-heading">
        <h3 id="runs-heading">Recent runs</h3>
        {executions.length === 0 ? (
          <EmptyState title="No runs recorded yet">
            <p>Runs appear here when {platformName(workflow.sourcePlatform)} reports them to the monitor.</p>
          </EmptyState>
        ) : (
          <ul className="run-list">
            {executions.map((exec) => (
              <RunRow key={exec.id} exec={exec} now={now} />
            ))}
          </ul>
        )}
      </section>

      <details className="disclosure tech">
        <summary>Technical details (for support)</summary>
        <dl className="meta-list">
          <dt>{platformName(workflow.sourcePlatform)} workflow ID</dt>
          <dd className="mono">{workflow.externalWorkflowId}</dd>
          <dt>Monitor ID</dt>
          <dd className="mono">{workflow.workflowId}</dd>
          <dt>Health value</dt>
          <dd className="mono">{workflow.healthStatus}</dd>
          <dt>Success rate (last {workflow.windowSize} runs)</dt>
          <dd>{workflow.successRate === null ? 'No data' : `${workflow.successRate}%`}</dd>
          <dt>Owner</dt>
          <dd>{workflow.ownerName ?? '—'}</dd>
          <dt>Own alert destination</dt>
          <dd>{workflow.hasNotificationDestination ? 'Yes' : 'No (uses the default Telegram chat)'}</dd>
          <dt>First seen</dt>
          <dd>{formatTimestamp(workflow.createdAt)}</dd>
        </dl>
        {executions.length > 0 ? (
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Run IDs">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Run ID</th>
                  <th scope="col">Status value</th>
                  <th scope="col">Error category</th>
                  <th scope="col">Started</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((exec) => (
                  <tr key={exec.id}>
                    <td className="mono">{exec.externalExecutionId}</td>
                    <td className="mono">{exec.status}</td>
                    <td className="mono">{exec.errorCategory ?? '—'}</td>
                    <td>{formatTimestamp(exec.startedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </details>
    </article>
  );
}
