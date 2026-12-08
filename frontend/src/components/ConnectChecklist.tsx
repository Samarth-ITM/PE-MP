import { useState, type ReactNode } from 'react';
import type { SetupStatus } from '../types/api.ts';

/**
 * The short version of setup: four rows, each with its state and the one thing to do next.
 * Shown on the empty Overview and at the top of the Setup page.
 */

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="cx-copy">
      <code aria-label={label}>{value}</code>
      <button
        type="button"
        className="btn btn-secondary btn-small"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false)
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function Row({
  done,
  title,
  tag,
  state,
  children,
}: {
  done: boolean;
  title: string;
  tag: 'Required' | 'Optional' | 'n8n or Zapier';
  state: string;
  children?: ReactNode;
}) {
  return (
    <li className={`cx-row ${done ? 'cx-done' : ''}`}>
      <span className="cx-mark" aria-hidden="true">
        {done ? '✓' : ''}
      </span>
      <div className="cx-body">
        <div className="cx-head">
          <h3>{title}</h3>
          <span className="cx-tag">{tag}</span>
          <span className={`cx-state ${done ? 'cx-state-ok' : ''}`}>{state}</span>
        </div>
        {!done && children ? <div className="cx-todo">{children}</div> : null}
      </div>
    </li>
  );
}

export function ConnectChecklist({ status, origin }: { status: SetupStatus; origin: string }) {
  const hosted = status.hosting?.hosted ?? false;
  const base = status.hosting?.webhookBaseUrl ?? origin;
  const place = status.hosting?.settingsPlace ?? 'backend/.env';
  const n8nEvents = status.n8n.eventsReceived;
  const zapierEvents = status.zapier.eventsReceived;
  const platformDone = n8nEvents + zapierEvents > 0;
  const required = [status.telegram.ready, platformDone];
  const doneCount = required.filter(Boolean).length;

  const platform = (name: 'n8n' | 'Zapier', events: number, secretVar: string, path: string) => (
    <Row
      done={events > 0}
      title={`Connect ${name}`}
      tag="n8n or Zapier"
      state={events > 0 ? `${events} event${events === 1 ? '' : 's'} received` : 'No events yet'}
    >
      <p>
        {name === 'n8n'
          ? 'In n8n, add an HTTP Request node (POST) to your error workflow with this URL:'
          : 'In Zapier, add a Webhooks by Zapier → Custom Request step (POST) with this URL:'}
      </p>
      <CopyField label={`${name} webhook URL`} value={`${base}${path}`} />
      <p>
        Add the header <code>x-webhook-secret</code> with the value of <code>{secretVar}</code> from{' '}
        {hosted ? <strong>{place}</strong> : <code>{place}</code>}. Then run the automation once.
      </p>
    </Row>
  );

  return (
    <section className="cx card" aria-labelledby="cx-heading">
      <div className="cx-top">
        <div>
          <p className="eyebrow">Get connected</p>
          <h2 id="cx-heading">
            {doneCount === 2 ? 'Connected. Alerts are on.' : 'Two steps to your first alert'}
          </h2>
        </div>
        <div className="cx-progress" aria-label={`${doneCount} of 2 required steps done`}>
          <span style={{ width: `${(doneCount / 2) * 100}%` }} />
        </div>
      </div>
      <ol className="cx-list">
        <Row
          done={status.telegram.ready}
          title="Turn on Telegram alerts"
          tag="Required"
          state={status.telegram.ready ? 'Connected' : 'Not connected'}
        >
          <p>Paste your bot token and chat ID. They are checked with Telegram before saving.</p>
          <a className="btn btn-primary btn-small" href="#/keys">
            Add Telegram keys
          </a>
        </Row>
        {platform('n8n', n8nEvents, 'N8N_WEBHOOK_SECRET', '/webhooks/n8n')}
        {platform('Zapier', zapierEvents, 'ZAPIER_WEBHOOK_SECRET', '/webhooks/zapier')}
        <Row
          done={status.ai.configured}
          title="Plain-language explanations with Gemini"
          tag="Optional"
          state={status.ai.configured ? 'On' : 'Off: built-in explanations'}
        >
          <a className="btn btn-secondary btn-small" href="#/keys">
            Add a Gemini key
          </a>
        </Row>
      </ol>
      <p className="muted small cx-foot">
        Need more detail? <a href="#/setup">Open the step-by-step guide</a>.
      </p>
    </section>
  );
}
