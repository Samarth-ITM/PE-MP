import { useState, type FormEvent } from 'react';
import type { MonitorApi } from '../api/client.ts';
import type { AuthStatus, AuthUser } from '../types/api.ts';
import { Wordmark } from './Brand.tsx';
import { IconCheck } from './Icons.tsx';
import { TelegramPhone } from './Landing.tsx';

export interface AuthPageProps {
  mode: 'login' | 'signup';
  status: AuthStatus;
  api: MonitorApi;
  onSignedIn: (user: AuthUser) => void;
}

export function AuthPage({ mode: requested, status, api, onSignedIn }: AuthPageProps) {
  // The very first visit always creates the owner account.
  const mode = status.needsFirstAccount ? 'signup' : requested === 'signup' && !status.signupOpen ? 'login' : requested;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const needsCode = mode === 'signup' && Boolean(status.setupCodeRequired);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'signup' && password.length < 10) {
      setError('Use a password of at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      const res =
        mode === 'signup'
          ? await api.signup({ name: name.trim(), email: email.trim(), password, ...(needsCode ? { setupCode: setupCode.trim() } : {}) })
          : await api.login({ email: email.trim(), password });
      setPassword('');
      onSignedIn(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="auth-panel">
        <a href="#/" className="auth-brand" aria-label="Back to the home page">
          <Wordmark />
        </a>
        <div className="auth-box">
          <h1>{mode === 'signup' ? (status.needsFirstAccount ? 'Create the owner account' : 'Create your account') : 'Welcome back'}</h1>
          <p className="muted">
            {mode === 'signup'
              ? status.needsFirstAccount
                ? 'You are the first person here, so this account will own the monitor.'
                : 'Sign up to see your workflows and alerts.'
              : 'Sign in to see your workflows and alerts.'}
          </p>
          <form onSubmit={(e) => void submit(e)} noValidate>
            {needsCode ? (
              <div className="form-field">
                <label htmlFor="auth-setup">Setup code</label>
                <input
                  id="auth-setup"
                  className="text-input"
                  autoComplete="off"
                  spellCheck={false}
                  value={setupCode}
                  onChange={(e) => setSetupCode(e.target.value)}
                  required
                  aria-describedby="auth-setup-hint"
                />
                <span id="auth-setup-hint" className="muted small">
                  Find <code>OWNER_SETUP_CODE</code> in your hosting dashboard. It stops strangers claiming this monitor.
                </span>
              </div>
            ) : null}
            {mode === 'signup' ? (
              <div className="form-field">
                <label htmlFor="auth-name">Name</label>
                <input id="auth-name" className="text-input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
              </div>
            ) : null}
            <div className="form-field">
              <label htmlFor="auth-email">Email</label>
              <input id="auth-email" className="text-input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="form-field">
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                className="text-input"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={mode === 'signup' ? 10 : undefined}
              />
              {mode === 'signup' ? <span className="field-hint">At least 10 characters.</span> : null}
            </div>
            {error ? (
              <p className="banner banner-error" role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}
            </button>
          </form>
          {!status.needsFirstAccount ? (
            <p className="auth-switch">
              {mode === 'login' ? (
                status.signupOpen ? (
                  <>
                    New here? <a href="#/signup">Create an account</a>
                  </>
                ) : (
                  <>Need access? Ask the owner of this monitor.</>
                )
              ) : (
                <>
                  Already have an account? <a href="#/login">Sign in</a>
                </>
              )}
            </p>
          ) : null}
        </div>
        <p className="auth-foot muted small">Passwords are stored only as secure hashes.</p>
      </div>
      <div className="auth-art" aria-hidden="true">
        <div className="auth-art-inner">
          <TelegramPhone />
          <ul className="auth-points">
            <li>
              <IconCheck size={16} /> One alert per problem
            </li>
            <li>
              <IconCheck size={16} /> “Fixed” only after a real success
            </li>
            <li>
              <IconCheck size={16} /> Hand off to your AI agent
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
