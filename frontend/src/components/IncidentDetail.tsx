import { useState } from 'react';
import type { IncidentDetailsView, IncidentExplanation } from '../types/api.ts';
import { formatDurationMs, formatTimestamp } from '../utils/format.ts';
import {
  incidentStateLabel,
  incidentTitle,
  platformName,
  retryDescription,
  runResultLabel,
  urgencyLabel,
  workflowNoun,
} from '../utils/plain.ts';
import { BackLink, Pill, PlatformTag } from './ui.tsx';
import { IconCopy, IconExternal } from './Icons.tsx';

export interface IncidentDetailProps {
  details: IncidentDetailsView;
  actionPending: boolean;
  actionError: string | null;
  onAcknowledge: (incidentId: number) => Promise<void>;
  onResolve: (incidentId: number, note?: string) => Promise<void>;
  /** Copies a ready-to-paste brief for an AI agent. */
  onCopyBrief?: (incidentId: number) => void;
}

/** Fallback for incidents stored before explanations were saved. */
function explanationFor(details: IncidentDetailsView): IncidentExplanation {
  const { incident } = details;
  if (incident.aiExplanation) {
    return incident.aiExplanation;
  }
  return {
    whatHappened:
      incident.aiSummary ??
      incident.sanitizedDiagnosticError ??
      'The automation reported a problem, but no details were included.',
    impact:
      incident.incidentType === 'DELAY'
        ? 'Results from this automation may arrive late.'
        : 'Failed runs did not finish, so anything this automation normally creates, updates, or sends during those runs may be missing.',
    nextSteps: [
      `Open the failed run in ${platformName(incident.sourcePlatform)} to see the full error and which step stopped.`,
    ],
    uncertainty: null,
    source: incident.aiSummaryStatus === 'GENERATED' ? 'AI' : 'RULES',
    stepsSource: 'RULES',
  };
}

function SourceNote({ source, aiFellBack }: { source: 'AI' | 'RULES'; aiFellBack: boolean }) {
  return source === 'AI' ? (
    <p className="source-note source-ai">
      Written by AI from the error details. It may be incomplete; check it against the run in your
      automation platform.
    </p>
  ) : (
    <p className="source-note">
      Built-in explanation based on the type of error, not written by AI.
      {aiFellBack ? ' Gemini was off or did not give a usable answer in time for this problem.' : ''}
    </p>
  );
}

type StepState = 'done' | 'bad' | 'wait' | 'skip';

function Lifecycle({ details }: { details: IncidentDetailsView }) {
  const { incident, retryState, alertAttempts } = details;
  const sent = alertAttempts.some((a) => a.deliveryStatus === 'SENT' && a.triggerReason !== 'verified_recovery');
  const alertFailed = !sent && alertAttempts.some((a) => a.deliveryStatus === 'FAILED');
  const r = retryState?.status;
  const retry: [StepState, string] =
    r === 'SCHEDULED' ? ['wait', 'Scheduled']
    : r === 'DISPATCHED' || r === 'PENDING' ? ['done', 'Sent']
    : r === 'SUCCEEDED' ? ['done', 'Run succeeded']
    : r === 'EXHAUSTED' ? ['bad', 'Used up']
    : r === 'CANCELLED' ? ['skip', 'Stopped']
    : ['skip', r === 'NO_CALLBACK' ? 'Not available' : 'Not needed'];
  const closed = incident.status === 'RESOLVED';
  const fixed: [StepState, string] = closed
    ? incident.resolutionMethod === 'AUTOMATIC_RECOVERY' ? ['done', 'Confirmed by a run'] : ['skip', 'Closed by hand']
    : ['wait', 'Waiting for a good run'];
  const steps: Array<{ label: string; state: StepState; note: string }> = [
    { label: incident.incidentType === 'DELAY' ? 'Slow' : 'Failed', state: 'bad', note: `${incident.failureCount}×` },
    { label: 'Alerted', state: sent ? 'done' : alertFailed ? 'bad' : 'skip', note: sent ? 'Telegram' : alertFailed ? 'Not delivered' : 'Not yet' },
    { label: 'Retry', state: retry[0], note: retry[1] },
    { label: 'Fixed', state: fixed[0], note: fixed[1] },
  ];
  return (
    <ol className="lifecycle" aria-label="Where this problem stands">
      {steps.map((s) => (
        <li key={s.label} className={`lc-${s.state}`}>
          <span className="lc-dot" aria-hidden="true">
            {s.state === 'done' ? '✓' : s.state === 'bad' ? '!' : s.state === 'wait' ? '…' : '–'}
          </span>
          <strong>{s.label}</strong>
          <span>{s.note}</span>
        </li>
      ))}
    </ol>
  );
}

export function IncidentDetail({
  details,
  actionPending,
  actionError,
  onAcknowledge,
  onResolve,
  onCopyBrief,
}: IncidentDetailProps) {
  const [confirmingResolve, setConfirmingResolve] = useState(false);
  const [note, setNote] = useState('');
  const { incident, relatedExecutions, retryState, retryAttempts, alertAttempts } = details;
  const explanation = explanationFor(details);
  const platform = platformName(incident.sourcePlatform);
  const noun = workflowNoun(incident.sourcePlatform);
  const urgency = urgencyLabel(incident);
  const state = incidentStateLabel(incident);
  const retry = retryDescription(retryState, incident.sourcePlatform, formatTimestamp);
  const recoveryRun = relatedExecutions.find((e) => e.associationType === 'RECOVERY');
  const isDelay = incident.incidentType === 'DELAY';
  const open = incident.status !== 'RESOLVED';

  return (
    <article className="page" aria-labelledby="incident-heading">
      <BackLink />
      <header className="page-header">
        <div className="ih-top">
          <div>
            <p className="eyebrow">Problem #{incident.id}</p>
            <h2 id="incident-heading">{incidentTitle(incident)}</h2>
            <div className="pill-row">
              <Pill tone={state.tone}>{state.label}</Pill>
              {open ? <Pill tone={urgency.tone}>{urgency.label}</Pill> : null}
              <PlatformTag platform={incident.sourcePlatform} />
            </div>
          </div>
          <div className="ih-actions">
            {onCopyBrief ? (
              <button type="button" className="btn btn-primary" onClick={() => onCopyBrief(incident.id)}>
                <IconCopy size={16} /> Copy for AI agent
              </button>
            ) : null}
            {details.platformLink ? (
              <a className="btn btn-secondary" href={details.platformLink.url} target="_blank" rel="noreferrer noopener">
                <IconExternal size={15} /> {details.platformLink.label}
              </a>
            ) : null}
          </div>
        </div>
        <Lifecycle details={details} />
        {(() => {
          const sent = alertAttempts.filter((a) => a.deliveryStatus === 'SENT');
          const failed = alertAttempts.filter((a) => a.deliveryStatus === 'FAILED');
          if (sent.length > 0) {
            return (
              <p className="muted small">
                Telegram alert sent {formatTimestamp(sent[sent.length - 1].deliveredAt ?? sent[sent.length - 1].attemptedAt)}
                {sent.length > 1 ? ` (${sent.length} messages in total)` : ''}.
              </p>
            );
          }
          if (failed.length > 0) {
            return (
              <p className="muted small">
                A Telegram alert could not be delivered. Check Telegram in <a href="#/setup">Setup</a>.
              </p>
            );
          }
          return null;
        })()}
      </header>

      {actionError ? (
        <p className="banner banner-error" role="alert">
          {actionError}
        </p>
      ) : null}

      <ol className="qa-list">
        <li className="card qa">
          <h3>What happened?</h3>
          <p>{explanation.whatHappened}</p>
          {explanation.uncertainty ? <p className="muted">Note: {explanation.uncertainty}</p> : null}
          <SourceNote source={explanation.source} aiFellBack={incident.aiSummaryStatus === 'FALLBACK'} />
        </li>

        <li className="card qa">
          <h3>Which automation was affected?</h3>
          <p className="card-workflow">
            <a href={`#/workflows/${incident.workflowId}`} className="wf-name">
              {incident.workflowName}
            </a>
            <PlatformTag platform={incident.sourcePlatform} />
          </p>
          <p className="muted">
            {isDelay ? 'Slow runs' : 'Failures'} recorded: <strong>{incident.failureCount}</strong> · first{' '}
            {formatTimestamp(incident.firstFailureAt)} · latest {formatTimestamp(incident.latestFailureAt)}
          </p>
        </li>

        <li className="card qa">
          <h3>Which part failed?</h3>
          {incident.failedStep ? (
            <p>
              The <strong className="wf-name">“{incident.failedStep}”</strong> step, as reported by {platform}.
            </p>
          ) : (
            <p className="muted">
              {platform} did not say which step failed. Open the run in {platform} to find it. (Tip: include
              the failed step name in the event the {noun} sends, and it will show here.)
            </p>
          )}
        </li>

        <li className="card qa">
          <h3>What does this mean for me?</h3>
          <p>{explanation.impact}</p>
        </li>

        <li className="card qa">
          <h3>What should I check?</h3>
          <ul className="step-list">
            {explanation.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
          <p className="source-note">
            These are suggestions for you to do in {platform}. The monitor has not made any of these changes.
            {explanation.source === 'AI' && explanation.stepsSource !== 'RULES' ? ' Suggested by AI.' : ''}
          </p>
        </li>

        <li className="card qa">
          <h3>Is the monitor retrying?</h3>
          <p>
            <Pill tone={retry.tone}>{retry.headline}</Pill>
          </p>
          <p>{retry.detail}</p>
          {retryAttempts.length > 0 ? (
            <ul className="simple-list small">
              {retryAttempts.map((att) => (
                <li key={att.id}>
                  Try {att.attemptNumber}:{' '}
                  {att.status === 'DISPATCHED'
                    ? `request sent ${formatTimestamp(att.dispatchedAt)}${att.callbackStatusCode ? ` and accepted (HTTP ${att.callbackStatusCode})` : ''}`
                    : att.status === 'FAILED'
                      ? `request could not be delivered${att.sanitizedErrorMessage ? ` (${att.sanitizedErrorMessage})` : ''}`
                      : att.status === 'NO_CALLBACK'
                        ? 'not sent: no retry address configured'
                        : 'being sent'}
                </li>
              ))}
            </ul>
          ) : null}
        </li>

        <li className={`card qa ${open ? '' : 'qa-done'}`}>
          <h3>Has it been fixed?</h3>
          {!open && incident.resolutionMethod === 'AUTOMATIC_RECOVERY' ? (
            <p>
              <strong>Yes.</strong> A successful run was reported
              {recoveryRun ? ` at ${formatTimestamp(recoveryRun.completedAt ?? recoveryRun.startedAt)}` : ''}, which
              confirms the {noun} is working again.
            </p>
          ) : !open ? (
            <p>
              <strong>Closed by hand</strong> on {formatTimestamp(incident.resolvedAt)}. This was not confirmed by a
              successful run. If the {noun} fails again, a new problem will be opened.
            </p>
          ) : (
            <p>
              <strong>Not yet.</strong> No successful run has been reported since this started. The monitor will mark
              it fixed automatically when the next run succeeds.
            </p>
          )}
        </li>
      </ol>

      {open ? (
        <section className="card actions" aria-labelledby="actions-heading">
          <h3 id="actions-heading">Update this problem</h3>
          {incident.status === 'OPEN' ? (
            <div className="action-item">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={actionPending}
                onClick={() => void onAcknowledge(incident.id)}
              >
                Mark as seen
              </button>
              <p className="muted small">
                Lets others know someone is looking at it. It stays open; retries and alerts are not changed.
              </p>
            </div>
          ) : (
            <p className="muted small">Marked as seen on {formatTimestamp(incident.acknowledgedAt)}.</p>
          )}

          <div className="action-item">
            {!confirmingResolve ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={actionPending}
                  onClick={() => setConfirmingResolve(true)}
                >
                  Close as fixed…
                </button>
                <p className="muted small">
                  Use this after you have fixed the cause yourself. It cancels any scheduled automatic retries for
                  this problem.
                </p>
              </>
            ) : (
              <form
                className="confirm-box"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onResolve(incident.id, note).then(() => {
                    setNote('');
                    setConfirmingResolve(false);
                  });
                }}
              >
                <p>
                  <strong>Close this problem?</strong> Scheduled retries will be cancelled. The monitor has not
                  confirmed a successful run, so it will be recorded as closed by hand.
                </p>
                <label htmlFor={`resolve-note-${incident.id}`}>What did you fix? (optional)</label>
                <input
                  id={`resolve-note-${incident.id}`}
                  type="text"
                  className="text-input"
                  maxLength={200}
                  value={note}
                  disabled={actionPending}
                  onChange={(event) => setNote(event.target.value)}
                />
                <div className="button-row">
                  <button type="submit" className="btn btn-primary" disabled={actionPending}>
                    Yes, close it
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={actionPending}
                    onClick={() => setConfirmingResolve(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      ) : null}

      <details className="disclosure tech">
        <summary>Technical details (for support)</summary>
        <dl className="meta-list">
          <dt>Incident ID</dt>
          <dd className="mono">{incident.id}</dd>
          <dt>Status / severity / type</dt>
          <dd className="mono">
            {incident.status} / {incident.severity ?? '—'} / {incident.incidentType}
          </dd>
          <dt>Error category</dt>
          <dd className="mono">{incident.errorCategory}</dd>
          <dt>{platform} workflow ID</dt>
          <dd className="mono">{incident.externalWorkflowId}</dd>
          <dt>Error message (secrets removed)</dt>
          <dd className="mono wrap">{incident.sanitizedDiagnosticError ?? '—'}</dd>
          <dt>Explanation source</dt>
          <dd className="mono">{incident.aiSummaryStatus ?? '—'}</dd>
          <dt>Resolution method</dt>
          <dd className="mono">{incident.resolutionMethod ?? '—'}</dd>
          {retryState ? (
            <>
              <dt>Retry state</dt>
              <dd className="mono">
                {retryState.status} ({retryState.attemptCount}/{retryState.maxAttempts})
                {retryState.lastDecisionReason ? ` — ${retryState.lastDecisionReason}` : ''}
              </dd>
            </>
          ) : null}
        </dl>

        <h4>Related runs ({relatedExecutions.length})</h4>
        {relatedExecutions.length === 0 ? (
          <p className="muted">No runs linked.</p>
        ) : (
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Related runs">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Run ID</th>
                  <th scope="col">Linked as</th>
                  <th scope="col">Result</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Started</th>
                  <th scope="col">Error</th>
                </tr>
              </thead>
              <tbody>
                {relatedExecutions.map((exec) => (
                  <tr key={`${exec.id}-${exec.associationType}`}>
                    <td className="mono">{exec.externalExecutionId}</td>
                    <td className="mono">{exec.associationType}</td>
                    <td>{runResultLabel(exec.status, exec.isDelayed).label}</td>
                    <td>{formatDurationMs(exec.durationMs)}</td>
                    <td>{formatTimestamp(exec.startedAt)}</td>
                    <td className="wrap">{exec.sanitizedErrorMessage ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h4>Telegram alerts ({alertAttempts.length})</h4>
        {alertAttempts.length === 0 ? (
          <p className="muted">No alert was needed or sent for this problem.</p>
        ) : (
          <ul className="simple-list small">
            {alertAttempts.map((alert) => (
              <li key={alert.id}>
                <span className="mono">{alert.deliveryStatus}</span> to {alert.maskedDestination ?? 'unconfigured'} —{' '}
                {alert.triggerReason.replace(/_/g, ' ')} at {formatTimestamp(alert.attemptedAt)}
                {alert.sanitizedErrorMessage ? ` (${alert.sanitizedErrorMessage})` : ''}
              </li>
            ))}
          </ul>
        )}
      </details>
    </article>
  );
}
