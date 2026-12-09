import { useEffect, useState, type ReactNode } from 'react';
import type { SourcePlatform } from '../types/api.ts';
import { platformName, type Tone } from '../utils/plain.ts';

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export function PlatformTag({ platform }: { platform: SourcePlatform }) {
  return (
    <span className={`platform-tag platform-${platform}`} title={`Runs on ${platformName(platform)}`}>
      {platformName(platform)}
    </span>
  );
}

export function LoadingState({ message }: { message: string }) {
  // The free hosting plan sleeps when idle and takes up to a minute to wake. After a few
  // seconds, say so, so a slow first load does not look broken.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="state-box" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <p>{message}</p>
      {slow ? (
        <p className="muted small">
          Waking up the server. It pauses when nobody has used it for a while, so the first load can take up to a
          minute.
        </p>
      ) : null}
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="state-box state-error" role="alert">
      <p className="state-title">{title}</p>
      <p>{message}</p>
      {onRetry ? (
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state-box state-empty">
      <p className="state-title">{title}</p>
      {children}
    </div>
  );
}

export function BackLink() {
  return (
    <a href="#/dashboard" className="back-link">
      ← Back to overview
    </a>
  );
}
