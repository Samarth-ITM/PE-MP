import { useEffect, useRef, useState } from 'react';
import type { WorkflowOverviewItem } from '../types/api.ts';
import { IconBolt, IconNodes, IconSend, IconShield } from './Icons.tsx';

function canAnimate(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    typeof window.requestAnimationFrame === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** A number that counts up to its value; renders the final value directly when motion is off. */
export function CountUp({ value, durationMs = 700 }: { value: number; durationMs?: number }) {
  const [shown, setShown] = useState(() => (canAnimate() ? 0 : value));
  const from = useRef(shown);
  useEffect(() => {
    if (!canAnimate()) {
      setShown(value);
      return undefined;
    }
    const start = performance.now();
    const begin = from.current;
    let frame = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / durationMs);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = Math.round(begin + (value - begin) * eased);
      setShown(next);
      from.current = next;
      if (p < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [value, durationMs]);
  return <>{shown}</>;
}

/**
 * A live picture of the monitor: automations report in from n8n and Zapier, the monitor
 * evaluates them, and alerts go out to Telegram. Packets move only along active links,
 * and the Telegram link turns red when there are open problems.
 */
export function LivePipeline({ workflows, openProblems }: { workflows: WorkflowOverviewItem[]; openProblems: number }) {
  const n8n = workflows.filter((w) => w.sourcePlatform === 'n8n').length;
  const zapier = workflows.filter((w) => w.sourcePlatform === 'zapier').length;
  const alerting = openProblems > 0;
  const label = `Live view: ${n8n} n8n and ${zapier} Zapier automation${n8n + zapier === 1 ? '' : 's'} report to the monitor; ${
    alerting ? `${openProblems} open problem${openProblems === 1 ? '' : 's'} sent to Telegram` : 'no alerts needed right now'
  }.`;
  return (
    <svg className="live-pipeline" viewBox="2 8 268 112" role="img" aria-label={label}>
      <path id="lp-a" d="M78 30 C110 30 110 60 128 60" className={`lp-wire ${n8n ? 'on' : ''}`} />
      <path id="lp-b" d="M78 90 C110 90 110 60 128 60" className={`lp-wire ${zapier ? 'on' : ''}`} />
      <path id="lp-c" d="M178 60 H214" className={`lp-wire on ${alerting ? 'bad' : ''}`} />
      {n8n ? (
        <circle r="3" className="lp-packet">
          <animateMotion dur="1.8s" repeatCount="indefinite" path="M78 30 C110 30 110 60 128 60" />
        </circle>
      ) : null}
      {zapier ? (
        <circle r="3" className="lp-packet">
          <animateMotion dur="2.2s" begin="0.6s" repeatCount="indefinite" path="M78 90 C110 90 110 60 128 60" />
        </circle>
      ) : null}
      {alerting ? (
        <circle r="3" className="lp-packet bad">
          <animateMotion dur="1.2s" repeatCount="indefinite" path="M178 60 H214" />
        </circle>
      ) : null}
      <LpNode x={8} y={14} label="n8n" sub={`${n8n} watched`} icon={<IconNodes size={14} />} />
      <LpNode x={8} y={74} label="Zapier" sub={`${zapier} watched`} icon={<IconBolt size={14} />} />
      <LpNode x={128} y={40} label="Monitor" sub="live" icon={<IconShield size={14} />} tone="brand" pulse />
      <LpNode
        x={214}
        y={40}
        label="Telegram"
        sub={alerting ? `${openProblems} alerting` : 'quiet'}
        icon={<IconSend size={14} />}
        tone={alerting ? 'bad' : 'ok'}
      />
    </svg>
  );
}

function LpNode({
  x,
  y,
  label,
  sub,
  icon,
  tone = 'idle',
  pulse = false,
}: {
  x: number;
  y: number;
  label: string;
  sub: string;
  icon: React.ReactNode;
  tone?: 'idle' | 'brand' | 'ok' | 'bad';
  pulse?: boolean;
}) {
  return (
    <g transform={`translate(${x} ${y})`} className={`lp-node lp-${tone}`}>
      {pulse ? <rect x="-3" y="-3" width="56" height="46" rx="11" className="lp-pulse" /> : null}
      <rect width="50" height="40" rx="9" className="lp-box" />
      <g transform="translate(18 5)" className="lp-icon">
        {icon}
      </g>
      <text x="25" y="28" textAnchor="middle" className="lp-label">
        {label}
      </text>
      <text x="25" y="36" textAnchor="middle" className="lp-sub">
        {sub}
      </text>
    </g>
  );
}
