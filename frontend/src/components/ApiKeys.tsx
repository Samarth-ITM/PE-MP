import { useState, type FormEvent } from 'react';
import type { MonitorApi } from '../api/client.ts';
import type { KeySource, SetupStatus, SetupTestResult } from '../types/api.ts';
import { IconKey, IconLock, IconSend, IconSparkle } from './Icons.tsx';
import { Pill } from './ui.tsx';
import { AgentTokens } from './AgentTokens.tsx';

export interface ApiKeysProps {
  status: SetupStatus;
  api: MonitorApi;
  onChanged: () => void;
}

function SourcePill({ source, what }: { source: KeySource | undefined; what: string }) {
  if (source === 'dashboard') return <Pill tone="ok">{what}: saved on this dashboard</Pill>;
  if (source === 'env') return <Pill tone="info">{what}: from server settings</Pill>;
  return <Pill tone="neutral">{what}: not set</Pill>;
}

type Result = { ok: boolean; message: string } | null;

function SecretInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  hint: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <div className="secret-input">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${id}-hint`}
        />
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setVisible((v) => !v)} aria-pressed={visible}>
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      <p id={`${id}-hint`} className="field-hint">
        {hint}
      </p>
    </div>
  );
}

function ResultLine({ result }: { result: Result }) {
  if (!result) return null;
  return (
    <p className={`banner ${result.ok ? 'banner-ok' : 'banner-error'}`} role={result.ok ? 'status' : 'alert'}>
      {result.message}
    </p>
  );
}

export function ApiKeys({ status, api, onChanged }: ApiKeysProps) {
  const [geminiKey, setGeminiKey] = useState('');
  const [model, setModel] = useState('');
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [busy, setBusy] = useState<'gemini' | 'telegram' | 'rm-gemini' | 'rm-telegram' | null>(null);
  const [geminiResult, setGeminiResult] = useState<Result>(null);
  const [telegramResult, setTelegramResult] = useState<Result>(null);

  const run = async (
    kind: NonNullable<typeof busy>,
    action: () => Promise<SetupTestResult>,
    setResult: (r: Result) => void,
    clear: () => void
  ) => {
    setBusy(kind);
    setResult(null);
    try {
      const r = await action();
      setResult({ ok: r.ok, message: r.message });
      if (r.ok) {
        clear();
        onChanged();
      }
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : 'Could not save. Nothing was changed.' });
    } finally {
      setBusy(null);
    }
  };

  const submitGemini = (e: FormEvent) => {
    e.preventDefault();
    if (!geminiKey.trim() && !model.trim()) {
      setGeminiResult({ ok: false, message: 'Paste a Gemini API key (and optionally a model name) first.' });
      return;
    }
    void run(
      'gemini',
      () => api.saveGeminiKey({ apiKey: geminiKey.trim() || undefined, model: model.trim() || undefined }),
      setGeminiResult,
      () => {
        setGeminiKey('');
        setModel('');
      }
    );
  };

  const submitTelegram = (e: FormEvent) => {
    e.preventDefault();
    if (!botToken.trim() && !chatId.trim()) {
      setTelegramResult({ ok: false, message: 'Paste a bot token, a chat ID, or both first.' });
      return;
    }
    void run(
      'telegram',
      () => api.saveTelegramKeys({ botToken: botToken.trim() || undefined, chatId: chatId.trim() || undefined }),
      setTelegramResult,
      () => {
        setBotToken('');
        setChatId('');
      }
    );
  };

  const editable = status.keysEditable !== false;

  return (
    <article className="page" aria-labelledby="keys-heading">
      <header className="page-hero">
        <p className="eyebrow">Bring your own keys</p>
        <h2 id="keys-heading">API keys</h2>
        <p className="lead">
          Use your own Gemini and Telegram accounts. Keys saved here work right away, with no restart, and take
          priority over any set in the server settings.
        </p>
      </header>

      <div className="trust-row" role="note">
        <span className="trust-item">
          <IconLock size={16} /> Encrypted on your server (AES-256)
        </span>
        <span className="trust-item">
          <IconKey size={16} /> Never shown again after saving
        </span>
        <span className="trust-item">
          <IconSparkle size={16} /> Checked with the provider before saving
        </span>
      </div>

      {!editable ? (
        <p className="banner banner-warn">
          Saving keys from the dashboard is turned off on this server. Add them to the server settings instead.
        </p>
      ) : null}

      <div className="keys-grid">
        <section className="card key-card" aria-labelledby="gemini-keys">
          <div className="key-card-head">
            <span className="key-logo key-logo-ai">
              <IconSparkle size={20} />
            </span>
            <div>
              <h3 id="gemini-keys">Gemini (AI explanations)</h3>
              <p className="muted">Optional. Without it, built-in explanations are used.</p>
            </div>
          </div>
          <div className="pill-row">
            <SourcePill source={status.ai.keySource} what="Key" />
            {status.ai.configured && status.ai.model ? <Pill tone="neutral">Model: {status.ai.model}</Pill> : null}
          </div>
          <form onSubmit={submitGemini} className="key-form">
            <SecretInput
              id="gemini-key"
              label="Gemini API key"
              value={geminiKey}
              onChange={setGeminiKey}
              placeholder={status.ai.keySource === 'none' ? 'Paste your key' : 'Paste a new key to replace it'}
              hint="Get one free at aistudio.google.com → Get API key."
            />
            <div className="form-field">
              <label htmlFor="gemini-model">Model (optional)</label>
              <input
                id="gemini-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={status.ai.model ?? 'gemini-3.1-flash-lite'}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="action-row">
              <button type="submit" className="btn btn-primary" disabled={!editable || busy !== null}>
                {busy === 'gemini' ? 'Checking with Google…' : 'Save and verify'}
              </button>
              {status.ai.keySource === 'dashboard' ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null}
                  onClick={() => void run('rm-gemini', () => api.removeKeys('gemini'), setGeminiResult, () => undefined)}
                >
                  Remove saved key
                </button>
              ) : null}
            </div>
          </form>
          <ResultLine result={geminiResult} />
        </section>

        <section className="card key-card" aria-labelledby="telegram-keys">
          <div className="key-card-head">
            <span className="key-logo key-logo-tg">
              <IconSend size={20} />
            </span>
            <div>
              <h3 id="telegram-keys">Telegram (alerts)</h3>
              <p className="muted">Required to receive alerts on your phone.</p>
            </div>
          </div>
          <div className="pill-row">
            <SourcePill source={status.telegram.tokenSource} what="Bot token" />
            <SourcePill source={status.telegram.chatSource} what="Chat" />
          </div>
          <form onSubmit={submitTelegram} className="key-form">
            <SecretInput
              id="telegram-token"
              label="Bot token"
              value={botToken}
              onChange={setBotToken}
              placeholder={status.telegram.tokenSource === 'none' ? '123456789:AA…' : 'Paste a new token to replace it'}
              hint="In Telegram, message @BotFather, send /newbot, and copy the token it gives you."
            />
            <SecretInput
              id="telegram-chat"
              label="Chat ID"
              value={chatId}
              onChange={setChatId}
              placeholder={status.telegram.chatSource === 'none' ? 'e.g. 123456789' : 'Leave empty to keep the current chat'}
              hint="Open your bot and press Start. Then message @userinfobot to see your ID. Group IDs start with -100."
            />
            <div className="action-row">
              <button type="submit" className="btn btn-primary" disabled={!editable || busy !== null}>
                {busy === 'telegram' ? 'Checking with Telegram…' : 'Save and verify'}
              </button>
              {status.telegram.tokenSource === 'dashboard' || status.telegram.chatSource === 'dashboard' ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null}
                  onClick={() => void run('rm-telegram', () => api.removeKeys('telegram'), setTelegramResult, () => undefined)}
                >
                  Remove saved keys
                </button>
              ) : null}
            </div>
          </form>
          <ResultLine result={telegramResult} />
          <p className="muted small">
            After saving, open <a href="#/setup">Setup → Step-by-step guide → step 7</a> to send a test message.
          </p>
        </section>
      </div>

      <AgentTokens api={api} />

      <section className="card subtle-card" aria-labelledby="keys-safety">
        <h3 id="keys-safety">How your keys are handled</h3>
        <ul className="plain-list">
          <li>Keys go only to this monitor’s server. They are not sent anywhere else except Google or Telegram themselves.</li>
          <li>
            They are stored encrypted. On a hosted server the encryption key is the <code>SETTINGS_ENCRYPTION_KEY</code>{' '}
            setting; on your own computer it is the file <code>backend/data/.monitor-key</code>. Keep either private.
          </li>
          <li>This page can replace or remove a key, but it can never show one. If you lose a key, create a new one with the provider.</li>
          <li>Only people signed in to this monitor can open this page.</li>
        </ul>
      </section>
    </article>
  );
}
