import type { IncidentListItem, SetupStatus, WorkflowOverviewItem } from '../types/api.ts';
import { formatRelative, formatTimestamp } from '../utils/format.ts';
import {
  incidentStateLabel,
  incidentTitle,
  isOpen,
  needsAttention,
  workflowState,
  runResultLabel,
  urgencyLabel,
} from '../utils/plain.ts';
import { EmptyState, Pill, PlatformTag } from './ui.tsx';
import { LivePipeline } from './LiveVisuals.tsx';
import { ConnectChecklist } from './ConnectChecklist.tsx';
import { IconAlert, IconClock, IconCopy, IconSparkle } from './Icons.tsx';

export interface OverviewProps {
  workflows: WorkflowOverviewItem[];
  incidents: IncidentListItem[];
  now: number;
  /** Copies an agent brief (one problem, or all open problems when id is omitted). */
  onCopyBrief?: (incidentId?: number) => void;
  /** Setup status, for the first-run checklist and the alerts-off notice. */
  setup?: SetupStatus | null;
}

function SystemStatus({ workflows, openIncidents }: { workflows: WorkflowOverviewItem[]; openIncidents: number }) {
  const attention = workflows.filter(needsAttention).length;
  const healthy = workflows.filter((w) => !needsAttention(w) && w.healthStatus !== 'UNKNOWN').length;
  const recovered = workflows.filter((w) => workflowState(w).label === 'Working again').length;
  const unknown = workflows.length - attention - healthy;

  let tone: 'ok' | 'warn' | 'neutral' = 'ok';
  let headline = 'Everything is working';
  let detail = 'All monitored automations are running normally and there are no open problems.';
  if (workflows.length === 0) {
    tone = 'neutral';
    headline = 'No automations connected yet';
    detail = 'Once n8n or Zapier sends its first event, your automations will appear here.';
  } else if (attention > 0 || openIncidents > 0) {
    tone = 'warn';
    headline =
      attention > 0
        ? `${attention} automation${attention === 1 ? ' needs' : 's need'} attention`
        : `${openIncidents} open problem${openIncidents === 1 ? '' : 's'}`;
    detail = 'Start with the problems listed below. Each one explains what went wrong and what to check.';
  } else if (unknown > 0 && healthy === 0) {
    tone = 'neutral';
    headline = 'Waiting for finished runs';
    detail = 'Automations are connected, but none has reported a finished run yet.';
  } else if (recovered > 0) {
    detail = `There are no open problems. ${recovered} automation${recovered === 1 ? '' : 's'} failed recently and ${recovered === 1 ? 'is' : 'are'} working again.`;
  }

  return (
    <section className={`hero hero-${tone}`} aria-labelledby="system-status-heading">
      <div className="hero-main">
      <p className="hero-kicker">
        <span className={`live-dot live-${tone}`} aria-hidden="true" /> System status
      </p>
      <h2 id="system-status-heading">{headline}</h2>
      <p>{detail}</p>
      {workflows.length === 0 ? (
        <a className="btn btn-primary" href="#/setup">
          Open the setup guide
        </a>
      ) : (
        <dl className="stat-row">
          <div className="stat">
            <dt>Working normally</dt>
            <dd>{healthy}</dd>
          </div>
          <div className="stat">
            <dt>Need attention</dt>
            <dd>{attention}</dd>
          </div>
          <div className="stat">
            <dt>Open problems</dt>
            <dd>{openIncidents}</dd>
          </div>
        </dl>
      )}
      </div>
      {workflows.length > 0 ? (
        <div className="hero-visual">
          <LivePipeline workflows={workflows} openProblems={openIncidents} />
        </div>
      ) : null}
    </section>
  );
}

function FailureDots({ count, delay }: { count: number; delay: boolean }) {
  const shown = Math.min(count, 8);
  return (
    <span className="fail-dots" aria-hidden="true">
      {Array.from({ length: shown }, (_, i) => (
        <i key={i} className={delay ? 'fd-warn' : 'fd-bad'} style={{ animationDelay: `${i * 60}ms` }} />
      ))}
      {count > shown ? <b>+{count - shown}</b> : null}
    </span>
  );
}

function ProblemCard({ incident, now, onCopy }: { incident: IncidentListItem; now: number; onCopy?: (id: number) => void }) {
  const urgency = urgencyLabel(incident);
  const state = incidentStateLabel(incident);
  const isDelay = incident.incidentType === 'DELAY';
  const countText = isDelay
    ? `${incident.failureCount} slow run${incident.failureCount === 1 ? '' : 's'}`
    : `Failed ${incident.failureCount} time${incident.failureCount === 1 ? '' : 's'}`;
  const tone = isDelay ? 'warn' : incident.severity === 'CRITICAL' ? 'bad' : 'warn';
  return (
    <li className={`problem-card pc-${tone}`}>
      <span className="pc-rail" aria-hidden="true" />
      <span className="pc-icon" aria-hidden="true">
        {isDelay ? <IconClock size={22} /> : <IconAlert size={22} />}
      </span>
      <div className="pc-body">
        <div className="card-top">
          <Pill tone={urgency.tone}>{urgency.label}</Pill>
          <Pill tone={state.tone}>{state.label}</Pill>
          <span className="pc-id">#{incident.id}</span>
        </div>
        <h3 className="card-title">{incidentTitle(incident)}</h3>
        <p className="card-workflow">
          <span className="wf-name">{incident.workflowName}</span>
          <PlatformTag platform={incident.sourcePlatform} />
        </p>
        <div className="pc-facts">
          <span className="pc-count">
            <FailureDots count={incident.failureCount} delay={isDelay} />
            {countText}
          </span>
          <span className="pc-fact">
            <IconClock size={13} />
            <time dateTime={incident.latestFailureAt} title={formatTimestamp(incident.latestFailureAt)}>
              last seen {formatRelative(incident.latestFailureAt, now)}
            </time>
          </span>
          {incident.failedStep ? <span className="pc-fact">📍 step “{incident.failedStep}”</span> : null}
          {incident.aiSummaryStatus === 'GENERATED' ? (
            <span className="pc-fact pc-ai">
              <IconSparkle size={13} /> Explained by AI
            </span>
          ) : null}
        </div>
      </div>
      <div className="pc-actions">
        <a className="btn btn-primary" href={`#/incidents/${incident.id}`}>
          See what happened
        </a>
        {onCopy ? (
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => onCopy(incident.id)}
            aria-label={`Copy problem #${incident.id} for an AI agent`}
            title="Copy for AI agent"
          >
            <IconCopy size={16} />
          </button>
        ) : null}
      </div>
    </li>
  );
}

function WorkflowCard({ wf, now }: { wf: WorkflowOverviewItem; now: number }) {
  const health = workflowState(wf);
  const latest = runResultLabel(wf.latestExecutionStatus, wf.latestExecutionDelayed);
  return (
    <li className="card workflow-card">
      <div className="card-top">
        <Pill tone={health.tone}>{health.label}</Pill>
        <PlatformTag platform={wf.sourcePlatform} />
      </div>
      <h3 className="card-title wf-name">{wf.workflowName}</h3>
      <p className="card-meta">
        Last run: <strong className={`text-${latest.tone}`}>{latest.label}</strong>
        {wf.latestExecutionAt ? (
          <>
            {' '}
            ·{' '}
            <time dateTime={wf.latestExecutionAt} title={formatTimestamp(wf.latestExecutionAt)}>
              {formatRelative(wf.latestExecutionAt, now)}
            </time>
          </>
        ) : null}
      </p>
      {wf.evaluatedExecutions > 0 ? (
        <div className="meter-wrap">
          <div className="meter" aria-hidden="true">
            <span
              className={`meter-fill meter-${health.tone}`}
              style={{ width: `${Math.round((wf.successfulExecutions / wf.evaluatedExecutions) * 100)}%` }}
            />
          </div>
          <p className="card-meta">
            {wf.successfulExecutions} of the last {wf.evaluatedExecutions} runs succeeded
          </p>
        </div>
      ) : (
        <p className="card-meta">No finished runs yet</p>
      )}
      <a
        className="btn btn-secondary"
        href={`#/workflows/${wf.workflowId}`}
        aria-label={`View details for ${wf.workflowName}`}
      >
        View details
      </a>
    </li>
  );
}

export function Overview({ workflows, incidents, now, onCopyBrief, setup }: OverviewProps) {
  // Most urgent first, then most recent (the API already returns newest first).
  const open = incidents
    .filter(isOpen)
    .sort((a, b) => Number(b.severity === 'CRITICAL') - Number(a.severity === 'CRITICAL'));
  const closed = incidents.filter((i) => !isOpen(i));
  const sortedWorkflows = [...workflows].sort((a, b) => {
    return workflowState(a).rank - workflowState(b).rank || a.workflowName.localeCompare(b.workflowName);
  });

  // First run: nothing has reported yet, so show what to do instead of empty boxes.
  if (workflows.length === 0 && incidents.length === 0 && setup) {
    return <ConnectChecklist status={setup} origin={window.location.origin} />;
  }

  return (
    <>
      {setup && !setup.telegram.ready ? (
        <p className="banner banner-warn" role="status">
          <strong>Telegram alerts are off.</strong> Problems are recorded here, but no message is sent.{' '}
          <a href="#/keys">Add your Telegram keys</a>
        </p>
      ) : null}
      <SystemStatus workflows={workflows} openIncidents={open.length} />

      <section className="section" aria-labelledby="problems-heading">
        <div className="section-head">
          <h2 id="problems-heading">Problems to look at</h2>
          {open.length > 0 && onCopyBrief ? (
            <button type="button" className="btn btn-secondary btn-small" onClick={() => onCopyBrief()}>
              <IconCopy size={15} /> Copy all for AI agent
            </button>
          ) : null}
        </div>
        {open.length === 0 ? (
          <EmptyState title="No open problems">
            <p>When an automation fails or runs late, it will be listed here with what to do next.</p>
          </EmptyState>
        ) : (
          <ul className="problem-list">
            {open.map((incident) => (
              <ProblemCard key={incident.id} incident={incident} now={now} onCopy={onCopyBrief} />
            ))}
          </ul>
        )}
      </section>

      <section className="section" aria-labelledby="workflows-heading">
        <h2 id="workflows-heading">Your automations</h2>
        {workflows.length === 0 ? (
          <EmptyState title="Nothing connected yet">
            <p>
              Follow the <a href="#/setup">setup guide</a> to connect n8n or Zapier. Automations
              appear here after their first event reaches the monitor.
            </p>
          </EmptyState>
        ) : (
          <ul className="card-grid">
            {sortedWorkflows.map((wf) => (
              <WorkflowCard key={wf.workflowId} wf={wf} now={now} />
            ))}
          </ul>
        )}
      </section>

      {closed.length > 0 ? (
        <section className="section" aria-labelledby="closed-heading">
          <details className="disclosure">
            <summary>
              <h2 id="closed-heading" className="inline-heading">
                Closed problems ({closed.length})
              </h2>
            </summary>
            <ul className="simple-list">
              {closed.map((incident) => {
                const state = incidentStateLabel(incident);
                return (
                  <li key={incident.id}>
                    <a href={`#/incidents/${incident.id}`}>
                      {incidentTitle(incident)} — <span className="wf-name">{incident.workflowName}</span>
                    </a>{' '}
                    <PlatformTag platform={incident.sourcePlatform} />{' '}
                    <Pill tone={state.tone}>{state.label}</Pill>{' '}
                    <span className="muted">{formatTimestamp(incident.resolvedAt)}</span>
                  </li>
                );
              })}
            </ul>
          </details>
        </section>
      ) : null}
    </>
  );
}
