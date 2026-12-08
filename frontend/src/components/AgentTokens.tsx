import { useEffect, useState, type FormEvent } from 'react';
import type { MonitorApi } from '../api/client.ts';
import type { AgentToken } from '../types/api.ts';
import { formatTimestamp } from '../utils/format.ts';
import { copyText } from '../utils/clipboard.ts';
import { IconCopy, IconNodes } from './Icons.tsx';

/** Read-only tokens that let an AI agent fetch open problems without a browser session. */
export function AgentTokens({ api }: { api: MonitorApi }) {
  const [tokens, setTokens] = useState<AgentToken[] | null>(null);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .listAgentTokens()
      .then(setTokens)
      .catch(() => setTokens([]));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.createAgentToken(label.trim() || 'AI agent');
      setFresh(res.token);
      setLabel('');
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not create a token.');
    } finally {
      setBusy(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return (
    <section className="card agent-tokens" aria-labelledby="agent-heading">
      <div className="key-card-head">
        <span className="key-logo key-logo-agent" aria-hidden="true">
          <IconNodes size={20} />
        </span>
        <div>
          <h3 id="agent-heading">AI agent access</h3>
          <p className="muted small">Read-only. Lets an agent fetch open problems. It cannot change anything.</p>
        </div>
      </div>

      {fresh ? (
        <div className="token-reveal" role="status">
          <p>
            <strong>Copy this token now.</strong> It will not be shown again.
          </p>
          <div className="token-row">
            <code>{fresh}</code>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => void copyText(fresh).then(() => setMessage('Token copied.'))}>
              <IconCopy size={14} /> Copy
            </button>
          </div>
          <pre className="lp-snippet small">
            <code>{`curl -H "Authorization: Bearer <token>" ${origin}/api/agent/issues.md`}</code>
          </pre>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setFresh(null)}>
            Done, hide it
          </button>
        </div>
      ) : null}

      <form className="token-form" onSubmit={(e) => void create(e)}>
        <label htmlFor="token-label" className="visually-hidden">
          Token name
        </label>
        <input
          id="token-label"
          className="text-input"
          placeholder="Name, e.g. Claude"
          maxLength={60}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create token'}
        </button>
      </form>
      {message ? <p className="small muted" role="status">{message}</p> : null}

      {tokens && tokens.length > 0 ? (
        <ul className="token-list">
          {tokens.map((t) => (
            <li key={t.id}>
              <div>
                <strong>{t.label}</strong>
                <span className="muted small">
                  ends in …{t.hint} · {t.lastUsedAt ? `last used ${formatTimestamp(t.lastUsedAt)}` : 'never used'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => void api.revokeAgentToken(t.id).then(load)}
                aria-label={`Revoke token ${t.label}`}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
