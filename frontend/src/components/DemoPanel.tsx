import { useState } from 'react';
import type { DemoPlatform, MonitorApi } from '../api/client.ts';

interface DemoPanelProps {
  api: MonitorApi;
  /** Reloads the dashboard; called right away and again while n8n Cloud reports back. */
  onChanged: () => void;
}

const PLATFORMS: Array<{ id: DemoPlatform; name: string; workflow: string }> = [
  { id: 'n8n', name: 'n8n', workflow: 'Invoice Sync: sends each new invoice to a billing system' },
  { id: 'zapier', name: 'Zapier', workflow: 'New Lead to CRM: adds each new sales lead to the CRM' },
];

type Status = { tone: 'ok' | 'error'; text: string } | null;

/**
 * Presentation controls (owner only): break a sample automation, then fix it, and watch the
 * Telegram alert and the "fixed" message arrive. Sample runs use the normal monitoring pipeline.
 */
export function DemoPanel({ api, onChanged }: DemoPanelProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Record<DemoPlatform, Status>>({ n8n: null, zapier: null });

  const refreshSoon = (viaCloud: boolean) => {
    onChanged();
    // Runs sent through n8n Cloud report back a few seconds later.
    if (viaCloud) [3000, 7000, 14000].forEach((ms) => window.setTimeout(onChanged, ms));
  };

  const run = async (platform: DemoPlatform, action: 'break' | 'fix') => {
    setBusy(`${platform}-${action}`);
    setStatus((s) => ({ ...s, [platform]: null }));
    try {
      if (action === 'break') {
        const res = await api.demoBreak(platform);
        const cloud = res.via === 'n8n-cloud';
        setStatus((s) => ({
          ...s,
          [platform]: {
            tone: 'ok',
            text: cloud
              ? `3 failed runs sent through n8n Cloud. The Telegram alert and the new problem appear in a few seconds.`
              : `3 failed runs recorded${res.incidentId ? `: problem #${res.incidentId} is open` : ''}. Check Telegram for the alert.`,
          },
        }));
        refreshSoon(cloud);
      } else {
        const res = await api.demoFix(platform);
        const cloud = res.via === 'n8n-cloud';
        const closed = res.resolvedIncidentIds.length;
        setStatus((s) => ({
          ...s,
          [platform]: {
            tone: 'ok',
            text: cloud
              ? 'A successful run was sent through n8n Cloud. The problem closes itself and Telegram says FIXED in a few seconds.'
              : closed > 0
                ? `A successful run was recorded: problem #${res.resolvedIncidentIds.join(', #')} closed itself. Check Telegram for the FIXED message.`
                : 'A successful run was recorded. There was no open sample problem to close.',
          },
        }));
        refreshSoon(cloud);
      }
    } catch (err) {
      setStatus((s) => ({ ...s, [platform]: { tone: 'error', text: err instanceof Error ? err.message : 'That did not work. Try again.' } }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="section" aria-labelledby="demo-heading">
      <div className="section-head">
        <h2 id="demo-heading">Live demo</h2>
      </div>
      <p className="muted demo-intro">
        Break a sample automation and watch the monitor react: one alert on Telegram after three failures,
        then an automatic “fixed” message when it runs successfully again. Only you, the owner, see these buttons.
      </p>
      <ul className="card-grid demo-grid">
        {PLATFORMS.map((p) => {
          const s = status[p.id];
          return (
            <li key={p.id} className="card">
              <span className="demo-platform">{p.name}</span>
              <h3 className="card-title">Sample {p.workflow.split(':')[0]}</h3>
              <p className="muted small">{p.workflow.split(': ')[1]}</p>
              <div className="demo-actions">
                <button
                  type="button"
                  className="btn btn-danger-soft"
                  disabled={busy !== null}
                  onClick={() => void run(p.id, 'break')}
                >
                  {busy === `${p.id}-break` ? 'Sending…' : 'Give sample error'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy !== null}
                  onClick={() => void run(p.id, 'fix')}
                >
                  {busy === `${p.id}-fix` ? 'Sending…' : 'Fix the sample error'}
                </button>
              </div>
              {s ? (
                <p className={`banner ${s.tone === 'ok' ? 'banner-ok' : 'banner-error'} demo-status`} role="status">
                  {s.text}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
