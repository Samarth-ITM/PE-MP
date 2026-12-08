import { useId } from 'react';

/**
 * Logo mark: a heartbeat line that settles into a check mark (a workflow watched until it is
 * healthy again), with a small orange dot where the problem was caught.
 */
export function LogoMark({ size = 32, title }: { size?: number; title?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className="logo-mark"
    >
      <defs>
        <linearGradient id={`lg-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#1D4ED8" />
        </linearGradient>
      </defs>
      <rect width="40" height="40" rx="11" fill={`url(#lg-${id})`} />
      <path
        d="M7 21.5h6l3-7 4.5 13 3-6.5h2.5l3 3.5L35 15"
        fill="none"
        stroke="#fff"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="14.5" r="3" fill="#F97316" stroke="#fff" strokeWidth="1.5" />
    </svg>
  );
}

export function Wordmark({ sub = true }: { sub?: boolean }) {
  return (
    <span className="wordmark">
      <LogoMark size={30} />
      <span className="wordmark-text">
        <span className="wordmark-name">Reliability Monitor</span>
        {sub ? <span className="wordmark-sub">for n8n &amp; Zapier</span> : null}
      </span>
    </span>
  );
}
