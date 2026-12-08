import { useId, type CSSProperties, type ReactNode } from 'react';
import type { DemoScene } from './DemoPlayer.tsx';
import {
  IconBolt,
  IconCheck,
  IconKey,
  IconLock,
  IconNodes,
  IconSend,
  IconShield,
  IconSparkle,
  IconX,
} from './Icons.tsx';

/* ------------------------------------------------------------------ */
/* Small SVG building blocks. Everything is drawn in a 320 x 180 box.  */
/* ------------------------------------------------------------------ */

type Tone = 'ok' | 'bad' | 'idle' | 'brand' | 'ai' | 'tg';

const delay = (s: number): CSSProperties => ({ animationDelay: `${s}s` });

function Stage({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg className="scene-svg" viewBox="0 0 320 180" role="img" aria-label={label}>
      <defs>
        <pattern id="dots" width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.7" className="dot" />
        </pattern>
      </defs>
      <rect width="320" height="180" className="scene-bg" />
      <rect width="320" height="180" fill="url(#dots)" />
      {children}
    </svg>
  );
}

function Node({
  x,
  y,
  label,
  sub,
  icon,
  tone = 'idle',
  at = 0,
  w = 70,
}: {
  x: number;
  y: number;
  label: string;
  sub?: string;
  icon: ReactNode;
  tone?: Tone;
  at?: number;
  w?: number;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
    <g className={`nd nd-${tone} pop`} style={delay(at)}>
      <rect width={w} height="34" rx="7" className="nd-box" />
      <rect x="5" y="7" width="20" height="20" rx="5" className="nd-icon-bg" />
      <g transform="translate(9 11)" className="nd-icon">
        {icon}
      </g>
      <text x="30" y={sub ? 15 : 20} className="nd-label">
        {label}
      </text>
      {sub ? (
        <text x="30" y="25" className="nd-sub">
          {sub}
        </text>
      ) : null}
      {tone === 'ok' ? <Badge x={w - 4} ok /> : null}
      {tone === 'bad' ? <Badge x={w - 4} ok={false} /> : null}
    </g>
    </g>
  );
}

function Badge({ x, ok }: { x: number; ok: boolean }) {
  return (
    <g transform={`translate(${x} -4)`}>
      <g className={`badge ${ok ? 'badge-ok' : 'badge-bad'} pop`} style={delay(0.3)}>
        <circle r="6" />
        <g transform="translate(-4 -4)">{ok ? <IconCheck size={8} strokeWidth={3.5} /> : <IconX size={8} strokeWidth={3.5} />}</g>
      </g>
    </g>
  );
}

function Wire({ d, flow = false, tone = 'idle', at = 0, dur = 1.4 }: { d: string; flow?: boolean; tone?: Tone; at?: number; dur?: number }) {
  return (
    <g className={`wire wire-${tone} fade`} style={delay(at)}>
      <path d={d} className="wire-path" />
      {flow ? (
        <circle r="3" className="packet">
          <animateMotion dur={`${dur}s`} repeatCount="indefinite" path={d} begin={`${at}s`} />
        </circle>
      ) : null}
    </g>
  );
}

function Phone({ x, y, lines, at = 0, title = 'Monitor bot' }: { x: number; y: number; lines: Array<{ t: string; strong?: boolean; tone?: Tone }>; at?: number; title?: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
    <g className="slide-up" style={delay(at)}>
      <rect width="112" height="164" rx="14" className="phone" />
      <rect x="6" y="8" width="100" height="148" rx="9" className="phone-screen" />
      <rect x="6" y="8" width="100" height="18" rx="9" className="phone-bar" />
      <text x="56" y="20" textAnchor="middle" className="phone-title">
        {title}
      </text>
      <rect x="11" y="31" width="90" height={10 + lines.length * 9.5} rx="6" className="bubble pop" style={delay(at + 0.3)} />
      {lines.map((l, i) => (
        <text
          key={i}
          x="16"
          y={42 + i * 9.5}
          className={`bubble-line line-in ${l.strong ? 'strong' : ''} ${l.tone ? `tone-${l.tone}` : ''}`}
          style={delay(at + 0.5 + i * 0.35)}
        >
          {l.t}
        </text>
      ))}
    </g>
    </g>
  );
}

/** A form field whose value appears as if typed. */
function Field({ x, y, w = 130, label, value, at = 0, mask = false }: { x: number; y: number; w?: number; label: string; value: string; at?: number; mask?: boolean }) {
  const shown = mask ? '•'.repeat(Math.min(18, value.length)) : value;
  const id = `clip${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  return (
    <g transform={`translate(${x} ${y})`} className="fade" style={delay(Math.max(0, at - 0.3))}>
      <text y="-3" className="field-label">
        {label}
      </text>
      <rect width={w} height="15" rx="3.5" className="field-box" />
      <clipPath id={id}>
        <rect className="type-reveal" width={w} height="15" style={{ ...delay(at), animationTimingFunction: `steps(${Math.max(4, shown.length)})` }} />
      </clipPath>
      <text x="5" y="10.5" className="field-value" clipPath={`url(#${id})`}>
        {shown}
      </text>
    </g>
  );
}

function Caption({ x, y, children, at = 0, anchor = 'middle' }: { x: number; y: number; children: ReactNode; at?: number; anchor?: 'start' | 'middle' | 'end' }) {
  return (
    <text x={x} y={y} textAnchor={anchor} className="scene-note fade" style={delay(at)}>
      {children}
    </text>
  );
}

function Pointer({ from, to, at = 0 }: { from: [number, number]; to: [number, number]; at?: number }) {
  return (
    <g
      className="pointer"
      style={{ ...delay(at), '--x1': `${from[0]}px`, '--y1': `${from[1]}px`, '--x2': `${to[0]}px`, '--y2': `${to[1]}px` } as CSSProperties}
    >
      <path d="M0 0 L0 12 L3.4 9 L6 14 L8 13 L5.5 8 L10 8 Z" className="pointer-shape" />
    </g>
  );
}

const ic = (Icon: (p: { size?: number }) => ReactNode) => <Icon size={12} />;

/* ------------------------------------------------------------------ */
/* Videos                                                              */
/* ------------------------------------------------------------------ */

export const overviewDemo: DemoScene[] = [
  {
    caption: 'Your automations run in n8n or Zapier as usual. The monitor watches every run.',
    durationMs: 5000,
    render: () => (
      <Stage label="Three automation steps running successfully, with data flowing between them">
        <Node x={20} y={70} label="New order" sub="Trigger" icon={ic(IconBolt)} tone="ok" />
        <Node x={125} y={70} label="Update sheet" sub="Google Sheets" icon={ic(IconNodes)} tone="ok" at={0.3} />
        <Node x={230} y={70} label="Send Email" sub="Gmail" icon={ic(IconSend)} tone="ok" at={0.6} />
        <Wire d="M90 87 H125" flow tone="ok" at={0.4} />
        <Wire d="M195 87 H230" flow tone="ok" at={0.7} />
        <Caption x={160} y={150} at={1}>All runs succeeded</Caption>
      </Stage>
    ),
  },
  {
    caption: 'When a run fails, n8n or Zapier tells the monitor immediately: which automation, which step, and the error.',
    durationMs: 5500,
    render: () => (
      <Stage label="The Send Email step fails and a report travels to the monitor">
        <Node x={20} y={40} label="New order" sub="Trigger" icon={ic(IconBolt)} tone="ok" />
        <Node x={125} y={40} label="Update sheet" sub="Google Sheets" icon={ic(IconNodes)} tone="ok" />
        <Node x={230} y={40} label="Send Email" sub="Gmail" icon={ic(IconSend)} tone="bad" at={0.3} />
        <Wire d="M90 57 H125" tone="ok" />
        <Wire d="M195 57 H230" tone="ok" />
        <Wire d="M265 74 C265 110 200 125 165 125" flow tone="bad" at={0.9} dur={1.2} />
        <Node x={95} y={108} w={70} label="Monitor" sub="report received" icon={ic(IconShield)} tone="brand" at={1.2} />
        <Caption x={260} y={150} at={1.6}>“401 Unauthorized” at Send Email</Caption>
      </Stage>
    ),
  },
  {
    caption: 'The monitor explains it in plain language (Gemini, or built-in rules) and sends you one Telegram alert.',
    durationMs: 6500,
    render: () => (
      <Stage label="The monitor asks Gemini for a plain-language explanation and sends a Telegram alert">
        <Node x={14} y={30} label="Monitor" sub="3 failures" icon={ic(IconShield)} tone="brand" />
        <Node x={14} y={110} label="Gemini" sub="explains it" icon={ic(IconSparkle)} tone="ai" at={0.4} />
        <Wire d="M49 64 V110" flow tone="ai" at={0.6} />
        <Wire d="M84 47 C130 47 140 90 190 90" flow tone="tg" at={1.2} />
        <Phone
          x={196}
          y={8}
          at={1.4}
          lines={[
            { t: 'Workflow needs attention', strong: true, tone: 'bad' },
            { t: 'Automation: Order Mailer' },
            { t: 'Failed step: Send Email' },
            { t: 'Issue: login rejected' },
            { t: 'What to check:' },
            { t: 'reconnect the Gmail login' },
            { t: 'Failures so far: 3' },
            { t: 'Open problem #12 →', tone: 'brand' },
          ]}
        />
      </Stage>
    ),
  },
  {
    caption: 'You fix it. When the next run succeeds you get a “Fixed” message. A retry alone never counts as fixed.',
    durationMs: 6000,
    render: () => (
      <Stage label="The automation runs successfully again and a Fixed message arrives">
        <Node x={14} y={30} label="Send Email" sub="succeeded" icon={ic(IconSend)} tone="ok" />
        <Node x={14} y={110} label="Monitor" sub="recovery verified" icon={ic(IconShield)} tone="brand" at={0.5} />
        <Wire d="M49 64 V110" flow tone="ok" at={0.3} />
        <Wire d="M84 127 C140 127 150 90 190 90" flow tone="ok" at={1} />
        <Phone
          x={196}
          y={8}
          at={1.2}
          lines={[
            { t: 'Fixed: working again', strong: true, tone: 'ok' },
            { t: 'Automation: Order Mailer' },
            { t: 'Recovered: Yes - a' },
            { t: 'successful run at 10:58' },
            { t: 'Failures before: 3' },
          ]}
        />
      </Stage>
    ),
  },
];

export const n8nDemo: DemoScene[] = [
  {
    caption: 'In n8n, create a new workflow named “Error alerts”. It will receive every failure.',
    durationMs: 4500,
    render: () => (
      <Stage label="An empty n8n workflow named Error alerts">
        <rect x="0" y="0" width="320" height="20" className="app-bar" />
        <text x="10" y="13.5" className="app-bar-text">Error alerts</text>
        <g transform="translate(160 95)"><g className="pop pulse-ring" style={delay(0.4)}>
          <circle r="16" className="plus-circle" />
          <path d="M-6 0 H6 M0 -6 V6" className="plus-sign" />
        </g></g>
        <Caption x={160} y={135} at={0.6}>Add first step</Caption>
        <Pointer from={[40, 150]} to={[163, 100]} at={0.6} />
      </Stage>
    ),
  },
  {
    caption: 'Add an “Error Trigger” node. n8n runs this workflow whenever a watched workflow fails.',
    durationMs: 4500,
    render: () => (
      <Stage label="An Error Trigger node is added">
        <rect x="0" y="0" width="320" height="20" className="app-bar" />
        <text x="10" y="13.5" className="app-bar-text">Error alerts</text>
        <Node x={40} y={78} label="Error Trigger" sub="on failure" icon={ic(IconBolt)} tone="brand" at={0.3} w={84} />
        <Caption x={82} y={136} at={0.8}>Runs when any watched workflow fails</Caption>
      </Stage>
    ),
  },
  {
    caption: 'Add an “HTTP Request” node: Method POST, URL = your monitor’s /webhooks/n8n address.',
    durationMs: 6500,
    render: () => (
      <Stage label="An HTTP Request node is configured with method POST and the monitor URL">
        <rect x="0" y="0" width="320" height="20" className="app-bar" />
        <text x="10" y="13.5" className="app-bar-text">Error alerts</text>
        <Node x={14} y={78} label="Error Trigger" icon={ic(IconBolt)} tone="brand" w={74} />
        <Wire d="M88 95 H104" tone="idle" />
        <Node x={104} y={78} label="HTTP Request" icon={ic(IconSend)} tone="idle" at={0.2} w={78} />
        <g className="slide-left" style={delay(0.5)}>
          <rect x="192" y="26" width="122" height="146" rx="8" className="panel" />
          <text x="200" y="42" className="panel-title">HTTP Request</text>
          <Field x={200} y={60} w={106} label="Method" value="POST" at={1} />
          <Field x={200} y={92} w={106} label="URL" value="https://…/webhooks/n8n" at={1.8} />
          <Field x={200} y={124} w={106} label="Send body" value="JSON (error data)" at={2.8} />
        </g>
      </Stage>
    ),
  },
  {
    caption: 'Add the header x-webhook-secret with the value of N8N_WEBHOOK_SECRET, so only you can report.',
    durationMs: 5500,
    render: () => (
      <Stage label="A header named x-webhook-secret is added with a hidden value">
        <rect x="0" y="0" width="320" height="20" className="app-bar" />
        <text x="10" y="13.5" className="app-bar-text">Error alerts</text>
        <Node x={14} y={78} label="Error Trigger" icon={ic(IconBolt)} tone="brand" w={74} />
        <Wire d="M88 95 H104" tone="ok" />
        <Node x={104} y={78} label="HTTP Request" icon={ic(IconSend)} tone="ok" w={78} at={2.8} />
        <rect x="192" y="26" width="122" height="146" rx="8" className="panel" />
        <text x="200" y="42" className="panel-title">Headers</text>
        <Field x={200} y={62} w={106} label="Name" value="x-webhook-secret" at={0.5} />
        <Field x={200} y={96} w={106} label="Value" value="your-n8n-secret-value" mask at={1.4} />
        <g className="fade" style={delay(2.4)} transform="translate(200 128)">
          <g className="lock-ic">{<IconLock size={10} />}</g>
          <text x="14" y="8" className="field-label">Kept secret</text>
        </g>
      </Stage>
    ),
  },
  {
    caption: 'Finally, in each workflow you want watched: Settings → Error workflow → “Error alerts”. Done.',
    durationMs: 5000,
    render: () => (
      <Stage label="In a workflow's settings, Error alerts is selected as the error workflow">
        <rect x="60" y="22" width="200" height="136" rx="10" className="panel" />
        <text x="72" y="42" className="panel-title">Workflow settings</text>
        <text x="72" y="64" className="field-label">Error workflow</text>
        <rect x="72" y="68" width="176" height="18" rx="4" className="field-box" />
        <text x="78" y="80" className="field-value fade" style={delay(1.6)}>Error alerts</text>
        <g className="dropdown fade" style={delay(0.6)}>
          <rect x="72" y="88" width="176" height="44" rx="4" className="menu" />
          <text x="78" y="101" className="menu-item">No error workflow</text>
          <rect x="74" y="107" width="172" height="13" rx="3" className="menu-hi fade" style={delay(1.2)} />
          <text x="78" y="117" className="menu-item strong">Error alerts</text>
        </g>
        <Pointer from={[250, 170]} to={[120, 112]} at={0.4} />
        <g transform="translate(160 150)"><g className="pop" style={delay(2.2)}>
          <rect x="-30" y="-9" width="60" height="16" rx="8" className="saved-chip" />
          <text y="2.5" textAnchor="middle" className="saved-text">Saved ✓</text>
        </g></g>
      </Stage>
    ),
  },
];

export const zapierDemo: DemoScene[] = [
  {
    caption: 'In each Zap you want watched, add a last step: Webhooks by Zapier → Custom Request.',
    durationMs: 5000,
    render: () => (
      <Stage label="A Zap with a trigger, an action, and a new Webhooks Custom Request step">
        <Node x={115} y={14} label="New lead" sub="1. Trigger" icon={ic(IconBolt)} tone="ok" w={90} />
        <Wire d="M160 48 V62" tone="ok" />
        <Node x={115} y={62} label="Create contact" sub="2. Action" icon={ic(IconNodes)} tone="ok" w={90} />
        <Wire d="M160 96 V110" tone="idle" at={0.5} />
        <Node x={115} y={110} label="Custom Request" sub="3. Webhooks" icon={ic(IconSend)} tone="brand" w={90} at={0.7} />
        <Caption x={160} y={168} at={1.2}>Reports “success” after each run</Caption>
      </Stage>
    ),
  },
  {
    caption: 'Method POST, URL = your /webhooks/zapier address, header x-webhook-secret = your Zapier secret.',
    durationMs: 6000,
    render: () => (
      <Stage label="The Custom Request step is filled in with method, URL and secret header">
        <rect x="40" y="10" width="240" height="160" rx="10" className="panel" />
        <text x="52" y="28" className="panel-title">Custom Request</text>
        <Field x={52} y={46} w={216} label="Method" value="POST" at={0.4} />
        <Field x={52} y={78} w={216} label="URL" value="https://…/webhooks/zapier" at={1.1} />
        <Field x={52} y={110} w={100} label="Header name" value="x-webhook-secret" at={2.2} />
        <Field x={168} y={110} w={100} label="Header value" value="zapier-secret-value" mask at={3} />
        <Field x={52} y={142} w={216} label="Data" value='{"zapId": …, "status": "success"}' at={3.8} />
      </Stage>
    ),
  },
  {
    caption: 'For failures, make one extra Zap: trigger “Zapier Manager → New Zap Error”, then the same Custom Request.',
    durationMs: 6000,
    render: () => (
      <Stage label="A separate Zap reports errors from other Zaps to the monitor">
        <Node x={20} y={72} label="New Zap Error" sub="Zapier Manager" icon={ic(IconX)} tone="bad" w={90} />
        <Wire d="M110 89 H140" flow tone="bad" at={0.6} />
        <Node x={140} y={72} label="Custom Request" sub="status: error" icon={ic(IconSend)} tone="brand" w={90} at={0.4} />
        <Wire d="M230 89 H250" flow tone="bad" at={1} />
        <Node x={250} y={72} label="Monitor" icon={ic(IconShield)} tone="brand" w={64} at={1.2} />
        <Caption x={160} y={140} at={1.6}>Any Zap that errors is reported with its failed step</Caption>
      </Stage>
    ),
  },
  {
    caption: 'Press “Test step”. Zapier shows the monitor’s reply: 201 means it worked; 401 means the secret is wrong.',
    durationMs: 5000,
    render: () => (
      <Stage label="Testing the step shows a 201 response from the monitor">
        <rect x="40" y="20" width="240" height="140" rx="10" className="panel" />
        <text x="52" y="40" className="panel-title">Test step</text>
        <g transform="translate(52 52)"><g className="pop" style={delay(0.4)}>
          <rect width="216" height="30" rx="6" className="result-ok" />
          <text x="10" y="19" className="result-text">Status 201 · accepted: true</text>
        </g></g>
        <g className="fade" style={delay(1.4)} transform="translate(52 92)">
          <rect width="216" height="30" rx="6" className="result-bad" />
          <text x="10" y="19" className="result-text">Status 401 → check the secret header</text>
        </g>
        <Caption x={160} y={146} at={2}>The dashboard shows the event within seconds</Caption>
      </Stage>
    ),
  },
];

export const alertDemo: DemoScene[] = [
  {
    caption: 'The first line tells you how urgent it is. “Workflow needs attention” means something is broken now.',
    durationMs: 4500,
    render: () => <AlertPhone highlight={0} />,
  },
  {
    caption: 'Automation, platform and failed step tell you exactly where to look.',
    durationMs: 4500,
    render: () => <AlertPhone highlight={1} />,
  },
  {
    caption: '“Issue” and “What to check” are the plain-language explanation. AI-written text is always labelled.',
    durationMs: 5000,
    render: () => <AlertPhone highlight={2} />,
  },
  {
    caption: 'Status, retries and “Recovered” are facts from the monitor, not guesses. Open the dashboard for full details.',
    durationMs: 5000,
    render: () => <AlertPhone highlight={3} />,
  },
];

function AlertPhone({ highlight }: { highlight: number }) {
  const groups: Array<{ y: number; h: number; label: string }> = [
    { y: 36, h: 12, label: 'Urgency' },
    { y: 49, h: 30, label: 'Where' },
    { y: 80, h: 30, label: 'Explanation' },
    { y: 111, h: 39, label: 'Facts' },
  ];
  const lines = [
    { t: 'Workflow needs attention', strong: true, tone: 'bad' as Tone },
    { t: 'Automation: Order Mailer' },
    { t: 'Platform: n8n' },
    { t: 'Failed step: Send Email' },
    { t: 'Issue: login was rejected' },
    { t: 'What to check: reconnect' },
    { t: 'the Gmail credential' },
    { t: 'Status: Open - not fixed' },
    { t: 'Retries: not retried' },
    { t: 'Recovered: Not yet' },
    { t: 'Problem #12 → details', tone: 'brand' as Tone },
  ];
  const g = groups[highlight];
  return (
    <Stage label={`A Telegram alert with the ${g.label.toLowerCase()} section highlighted`}>
      <g transform="translate(104 0)">
        <rect width="112" height="180" rx="14" className="phone" />
        <rect x="6" y="8" width="100" height="166" rx="9" className="phone-screen" />
        <rect x="6" y="8" width="100" height="18" rx="9" className="phone-bar" />
        <text x="56" y="20" textAnchor="middle" className="phone-title">Monitor bot</text>
        <rect x="11" y="31" width="90" height="136" rx="6" className="bubble" />
        {lines.map((l, i) => (
          <text key={i} x="16" y={42 + i * 10.6} className={`bubble-line ${l.strong ? 'strong' : ''} ${l.tone ? `tone-${l.tone}` : ''}`}>
            {l.t}
          </text>
        ))}
        <rect x="9" y={g.y - 1} width="94" height={g.h + 2} rx="5" className="hl-box pop" />
      </g>
      <g className="slide-left" style={delay(0.3)}>
        <rect x="226" y={g.y + 4} width="80" height="20" rx="10" className="hl-chip" />
        <text x="266" y={g.y + 17.5} textAnchor="middle" className="hl-chip-text">{g.label}</text>
      </g>
    </Stage>
  );
}

export const keysDemo: DemoScene[] = [
  {
    caption: 'Open “API keys”, paste your Gemini key. It is hidden as you type.',
    durationMs: 5000,
    render: () => (
      <Stage label="A Gemini API key is pasted into a hidden field">
        <rect x="40" y="16" width="240" height="148" rx="10" className="panel" />
        <g transform="translate(52 28)" className="nd-ai">
          <rect width="20" height="20" rx="5" className="nd-icon-bg" />
          <g transform="translate(4 4)" className="nd-icon"><IconSparkle size={12} /></g>
        </g>
        <text x="80" y="42" className="panel-title">Gemini</text>
        <Field x={52} y={72} w={216} label="API key" value="AIzaSyD-example-key-12345" mask at={0.6} />
        <Field x={52} y={106} w={216} label="Model" value="gemini-2.5-flash" at={1.8} />
        <g className="fade" style={delay(2.6)} transform="translate(52 128)">
          <rect width="96" height="20" rx="6" className="btn-shape" />
          <text x="48" y="13.5" textAnchor="middle" className="btn-text">Save and verify</text>
        </g>
        <Pointer from={[300, 170]} to={[96, 140]} at={2.6} />
      </Stage>
    ),
  },
  {
    caption: 'The monitor checks the key with Google before saving. A wrong key is never stored.',
    durationMs: 4500,
    render: () => (
      <Stage label="The key is verified with Google">
        <Node x={30} y={72} label="Monitor" icon={ic(IconShield)} tone="brand" w={74} />
        <Wire d="M104 89 H200" flow tone="ai" at={0.3} />
        <Node x={200} y={72} label="Google AI" sub="key valid" icon={ic(IconSparkle)} tone="ok" w={86} at={1.4} />
        <Caption x={160} y={140} at={1.8}>Verified ✓</Caption>
      </Stage>
    ),
  },
  {
    caption: 'Saved keys are encrypted on your server and never shown again, only “Saved on this dashboard”.',
    durationMs: 5000,
    render: () => (
      <Stage label="The key is stored encrypted and shown only as saved">
        <rect x="40" y="30" width="240" height="110" rx="10" className="panel" />
        <text x="52" y="52" className="panel-title">Gemini</text>
        <g transform="translate(52 64)"><g className="pop" style={delay(0.3)}>
          <rect width="150" height="18" rx="9" className="saved-chip" />
          <text x="75" y="12.5" textAnchor="middle" className="saved-text">Using your key saved here</text>
        </g></g>
        <g className="fade" style={delay(1)} transform="translate(52 96)">
          <g className="lock-ic"><IconKey size={12} /></g>
          <text x="18" y="9" className="field-label">Encrypted (AES-256). The value is never sent back to the browser.</text>
        </g>
      </Stage>
    ),
  },
];
