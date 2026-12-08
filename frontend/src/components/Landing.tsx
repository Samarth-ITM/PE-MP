import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LogoMark, Wordmark } from './Brand.tsx';
import { DemoPlayer } from './DemoPlayer.tsx';
import { alertDemo, keysDemo, n8nDemo, overviewDemo, zapierDemo } from './demos.tsx';
import { IconBolt, IconCheck, IconKey, IconNodes, IconSend, IconShield, IconSparkle, IconX } from './Icons.tsx';
import { useReveal, useSmoothScroll } from './motion.ts';

export interface LandingProps {
  signedIn: boolean;
}

/* ------------------------------------------------------------------ */
/* Product visuals (built from real UI pieces, not screenshots)        */
/* ------------------------------------------------------------------ */

export const TELEGRAM_SAMPLE: Array<{ t: string; kind?: 'title' | 'rule' | 'tldr' | 'head' | 'link' | 'tag' }> = [
  { t: '🚨 WORKFLOW FAILED · needs you', kind: 'title' },
  { t: '━━━━━━━━━━━━━━', kind: 'rule' },
  { t: '⚡ TL;DR: "Invoice Sender" (n8n) failed 3 times at the "Call Billing API" step. Not fixed yet.', kind: 'tldr' },
  { t: '🧩 Workflow: Invoice Sender' },
  { t: '📍 Step: Call Billing API' },
  { t: '🔥 Urgency: High · failed repeatedly' },
  { t: '🛠 Do this next', kind: 'head' },
  { t: '1. Check if the billing service is down, then run it again.' },
  { t: '🔁 Retry: scheduled 17:32 IST · not a fix' },
  { t: '🔎 Full details: monitor/#/incidents/8', kind: 'link' },
  { t: '━━━━━━━━━━━━━━', kind: 'rule' },
  { t: '#problem8 · Reliability Monitor', kind: 'tag' },
];

export function TelegramPhone({ compact = false, fixed = true }: { compact?: boolean; fixed?: boolean }) {
  return (
    <div className={`tg-phone ${compact ? 'tg-compact' : ''}`} aria-label="Example Telegram alert" role="img">
      <div className="tg-notch" aria-hidden="true" />
      <div className="tg-header" aria-hidden="true">
        <LogoMark size={26} />
        <div>
          <strong>Reliability Monitor</strong>
          <span>bot</span>
        </div>
      </div>
      <div className="tg-chat" aria-hidden="true">
        <div className="tg-bubble tg-in">
          {TELEGRAM_SAMPLE.slice(0, compact ? 6 : undefined).map((l, i) => (
            <p key={i} className={l.kind ? `tg-${l.kind}` : undefined}>
              {l.t}
            </p>
          ))}
          <span className="tg-time">17:31</span>
        </div>
        {!compact ? (
          <div className="tg-buttons">
            <span>🔎 Open problem</span>
            <span>⚙️ Open in n8n</span>
          </div>
        ) : null}
        {fixed ? (
          <div className="tg-bubble tg-in tg-fixed">
            <p className="tg-title">✅ FIXED · working again</p>
            <p>⚡ A successful run closed problem #8.</p>
            <span className="tg-time">17:36</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AppWindow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="app-window" role="img" aria-label={label}>
      <div className="app-window-bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <em>monitor / overview</em>
      </div>
      <div className="app-window-body" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

function MiniIncident({ tone, title, wf, meta, chip }: { tone: 'bad' | 'warn' | 'ok'; title: string; wf: string; meta: string; chip: string }) {
  return (
    <div className={`mini-incident mi-${tone}`}>
      <span className="mi-dot" />
      <div className="mi-main">
        <strong>{title}</strong>
        <span>{wf}</span>
      </div>
      <span className="mi-chip">{chip}</span>
      <span className="mi-meta">{meta}</span>
    </div>
  );
}

function HeroVisual() {
  return (
    <div className="hero-visual-stack">
      <AppWindow label="The dashboard showing one problem that needs attention">
        <div className="mini-kpis">
          <div>
            <span>Working</span>
            <strong>12</strong>
          </div>
          <div className="k-bad">
            <span>Need you</span>
            <strong>1</strong>
          </div>
          <div>
            <span>Fixed today</span>
            <strong>3</strong>
          </div>
        </div>
        <MiniIncident tone="bad" title="Billing API unavailable" wf="Invoice Sender · n8n" chip="3×" meta="2 min ago" />
        <MiniIncident tone="warn" title="Running late" wf="Daily Report · n8n" chip="slow" meta="9 min ago" />
        <MiniIncident tone="ok" title="Working again" wf="CRM Sync · Zapier" chip="fixed" meta="1 h ago" />
      </AppWindow>
      <div className="hero-phone-wrap">
        <TelegramPhone compact fixed={false} />
      </div>
      <span className="float-chip fc-1">
        <IconSparkle size={14} /> Explained by Gemini
      </span>
      <span className="float-chip fc-2">
        <IconSend size={14} /> Alert in 4 s
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Scroll-driven "how it works" funnel                                 */
/* ------------------------------------------------------------------ */

const FUNNEL = [
  {
    icon: <IconBolt size={18} />,
    tag: '01 · Report',
    title: 'Your automation reports every run',
    text: 'One HTTP step in n8n or Zapier.',
    visual: (
      <div className="fv fv-report">
        <div className="fv-node">n8n</div>
        <div className="fv-node">Zapier</div>
        <div className="fv-beam" />
        <div className="fv-node fv-main">
          <LogoMark size={28} />
        </div>
        <div className="fv-run fv-run-ok">✓ run ok</div>
        <div className="fv-run fv-run-bad">✕ run failed</div>
      </div>
    ),
  },
  {
    icon: <IconShield size={18} />,
    tag: '02 · Group',
    title: 'Repeats become one problem',
    text: '3 failures in 10 minutes = 1 alert, not 3.',
    visual: (
      <div className="fv fv-group">
        {[0, 1, 2].map((i) => (
          <div key={i} className="fv-fail" style={{ animationDelay: `${i * 0.25}s` }}>
            ✕ HTTP 503
          </div>
        ))}
        <div className="fv-arrow">→</div>
        <div className="fv-problem">
          <strong>Problem #8</strong>
          <span>3 failures · critical</span>
        </div>
      </div>
    ),
  },
  {
    icon: <IconSparkle size={18} />,
    tag: '03 · Explain',
    title: 'Plain-language explanation',
    text: 'Gemini, checked for made-up facts. Secrets removed.',
    visual: (
      <div className="fv fv-explain">
        <div className="fv-raw">
          <code>HTTP 503 api_key=[REDACTED]</code>
        </div>
        <div className="fv-ai">
          <IconSparkle size={16} />
          <p>The billing service was down. Check it, then run the workflow again.</p>
        </div>
      </div>
    ),
  },
  {
    icon: <IconSend size={18} />,
    tag: '04 · Alert & recover',
    title: 'Telegram tells you — and tells you when it’s fixed',
    text: 'Fixed only when a real run succeeds.',
    visual: (
      <div className="fv fv-alert">
        <TelegramPhone compact fixed />
      </div>
    ),
  },
];

function Funnel() {
  const [active, setActive] = useState(0);
  const refs = useRef<Array<HTMLDivElement | null>>([]);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { rootMargin: '-45% 0px -45% 0px' }
    );
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);
  return (
    <div className="funnel">
      <div className="funnel-steps">
        {FUNNEL.map((s, i) => (
          <div
            key={s.tag}
            ref={(el) => {
              refs.current[i] = el;
            }}
            data-index={i}
            className={`funnel-step ${active === i ? 'is-active' : ''}`}
          >
            <span className="funnel-tag">
              {s.icon} {s.tag}
            </span>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
            <div className="funnel-visual-inline">{s.visual}</div>
          </div>
        ))}
      </div>
      <div className="funnel-stage" aria-hidden="true">
        <div className="funnel-stage-inner">
          {FUNNEL.map((s, i) => (
            <div key={s.tag} className={`funnel-frame ${active === i ? 'is-active' : ''}`}>
              {s.visual}
            </div>
          ))}
          <div className="funnel-progress">
            {FUNNEL.map((s, i) => (
              <span key={s.tag} className={i <= active ? 'on' : ''} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Walkthrough theatre                                                 */
/* ------------------------------------------------------------------ */

const WALKTHROUGHS = [
  { id: 'overview', tab: 'The big picture', title: 'From failure to fixed (23 s)', summary: 'A run fails, you get one clear alert, and a “Fixed” message when it works again.', scenes: overviewDemo },
  { id: 'n8n', tab: 'Connect n8n', title: 'Connect an n8n workflow (26 s)', summary: 'Add one HTTP Request step and an error workflow.', scenes: n8nDemo },
  { id: 'zapier', tab: 'Connect Zapier', title: 'Connect a Zap (22 s)', summary: 'Add a Webhooks by Zapier step that reports each run.', scenes: zapierDemo },
  { id: 'alert', tab: 'Read an alert', title: 'Read a Telegram alert (19 s)', summary: 'What each line means and what to do next.', scenes: alertDemo },
  { id: 'keys', tab: 'Add your keys', title: 'Use your own Gemini and Telegram keys (15 s)', summary: 'Paste a key; it is checked, encrypted and never shown again.', scenes: keysDemo },
];

function Theatre() {
  const [tab, setTab] = useState(0);
  const w = WALKTHROUGHS[tab];
  return (
    <div className="theatre">
      <div className="theatre-tabs" role="tablist" aria-label="Walkthroughs">
        {WALKTHROUGHS.map((item, i) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === i}
            className={tab === i ? 'is-active' : ''}
            onClick={() => setTab(i)}
          >
            <span className="theatre-num">{i + 1}</span>
            {item.tab}
          </button>
        ))}
      </div>
      <div className="theatre-screen">
        <DemoPlayer key={w.id} id={`lp-${w.id}`} title={w.title} summary={w.summary} scenes={w.scenes} autoPlay />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Agent hand-off                                                      */
/* ------------------------------------------------------------------ */

const BRIEF_LINES = [
  '# Problem #8: External service unavailable — open',
  '- **Platform:** n8n',
  '- **Workflow:** "Invoice Sender"',
  '- **Failed step:** "Call Billing API"',
  '- **Open in n8n:** …/workflow/Cjt0x…/executions/34',
  '## Error (secrets removed)',
  'HTTP 503 api_key=[REDACTED]',
  '## Instructions for the AI agent',
  '- Fix the cause, then trigger one test run.',
  '- Never ask for passwords or tokens in chat.',
];

function AgentVisual() {
  return (
    <div className="agent-visual">
      <div className="agent-card">
        <span className="agent-badge">Problem #8</span>
        <strong>Billing API unavailable</strong>
        <span className="agent-sub">Invoice Sender · n8n</span>
        <span className="agent-copy">
          <IconNodes size={15} /> Copy for AI agent
        </span>
      </div>
      <div className="agent-arrow" aria-hidden="true" />
      <div className="code-window" role="img" aria-label="The copied brief pasted into an AI agent">
        <div className="app-window-bar" aria-hidden="true">
          <span />
          <span />
          <span />
          <em>your AI agent</em>
        </div>
        <pre aria-hidden="true">
          {BRIEF_LINES.map((l, i) => (
            <span key={i} className="brief-line" style={{ animationDelay: `${0.3 + i * 0.18}s` }}>
              {l}
              {'\n'}
            </span>
          ))}
        </pre>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const FAQ = [
  {
    q: 'Does it fix my workflows with AI?',
    a: 'No. It never edits your workflows. Gemini explains what broke and suggests checks; for temporary errors it can ask n8n to run the workflow again. To change a workflow, press “Copy for AI agent” and give the brief to your own agent (for example Claude) that has access to n8n or Zapier.',
  },
  {
    q: 'When is a problem “fixed”?',
    a: 'Only when a real run of that workflow succeeds. A retry request, or an AI suggestion, never counts as a fix.',
  },
  {
    q: 'What happens if Gemini is slow or off?',
    a: 'You still get the problem and the alert, with a built-in explanation labelled “not written by AI”.',
  },
  {
    q: 'Can Zapier runs be retried automatically?',
    a: 'No — Zapier cannot re-run a failed Zap from outside. Zapier problems are detected, explained and alerted; you re-run them in Zapier.',
  },
  {
    q: 'Where are my keys stored?',
    a: 'Encrypted on your monitor server. They are checked with Gemini or Telegram before saving and never shown again.',
  },
];

export function Landing({ signedIn }: LandingProps) {
  const root = useRef<HTMLDivElement>(null);
  const lenis = useSmoothScroll();
  useReveal(root);

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (lenis.current) lenis.current.scrollTo(el, { offset: -72 });
    else el.scrollIntoView({ behavior: 'auto', block: 'start' });
  };
  const cta = signedIn ? { href: '#/dashboard', label: 'Open dashboard' } : { href: '#/signup', label: 'Get started' };

  return (
    <div className="lp" ref={root}>
      <header className="lp-nav">
        <a href="#/" className="lp-brand" aria-label="Reliability Monitor home">
          <Wordmark />
        </a>
        <nav aria-label="Sections" className="lp-links">
          <button type="button" onClick={() => go('how')}>How it works</button>
          <button type="button" onClick={() => go('watch')}>Walkthroughs</button>
          <button type="button" onClick={() => go('alerts')}>Alerts</button>
          <button type="button" onClick={() => go('agents')}>AI agents</button>
          <button type="button" onClick={() => go('faq')}>FAQ</button>
        </nav>
        <div className="lp-nav-cta">
          {signedIn ? null : (
            <a href="#/login" className="btn btn-ghost">
              Sign in
            </a>
          )}
          <a href={cta.href} className="btn btn-primary">
            {cta.label}
          </a>
        </div>
      </header>

      <main id="main-content">
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <span className="lp-eyebrow">
              <span className="live-dot live-ok" aria-hidden="true" /> Monitoring for n8n &amp; Zapier
            </span>
            <h1>
              Know the moment your <span className="hl">automations break.</span>
            </h1>
            <p className="lp-lead">One clear Telegram alert. A plain-language reason. A “Fixed” message when it really works again.</p>
            <div className="lp-cta-row">
              <a href={cta.href} className="btn btn-primary btn-lg">
                {cta.label}
              </a>
              <button type="button" className="btn btn-secondary btn-lg" onClick={() => go('watch')}>
                ▶ Watch how it works
              </button>
            </div>
            <ul className="lp-proof" aria-label="Highlights">
              <li>
                <IconCheck size={15} /> Never edits your workflows
              </li>
              <li>
                <IconCheck size={15} /> Secrets removed
              </li>
              <li>
                <IconCheck size={15} /> Your own keys
              </li>
            </ul>
          </div>
          <div className="lp-hero-visual">
            <HeroVisual />
          </div>
        </section>

        <section className="lp-strip reveal" aria-label="Works with">
          <span>Works with</span>
          <b>n8n</b>
          <b>Zapier</b>
          <b>Gemini</b>
          <b>Telegram</b>
          <b>Claude &amp; other AI agents</b>
        </section>

        <section id="how" className="lp-section">
          <div className="lp-head reveal">
            <span className="lp-kicker">How it works</span>
            <h2>From a failed run to a fixed one.</h2>
          </div>
          <Funnel />
        </section>

        <section id="watch" className="lp-section lp-tint">
          <div className="lp-head reveal">
            <span className="lp-kicker">Walkthroughs</span>
            <h2>See it before you set it up.</h2>
            <p>Short animated walkthroughs — illustrations, not recordings.</p>
          </div>
          <div className="reveal">
            <Theatre />
          </div>
        </section>

        <section id="alerts" className="lp-section">
          <div className="lp-split">
            <div className="reveal">
              <span className="lp-kicker">Telegram alerts</span>
              <h2>Readable at a glance. On your phone.</h2>
              <ul className="anatomy">
                <li>
                  <span className="an-ic">🚨</span>
                  <div>
                    <strong>What broke</strong>
                    <span>Title + one-line TL;DR</span>
                  </div>
                </li>
                <li>
                  <span className="an-ic">📍</span>
                  <div>
                    <strong>Where</strong>
                    <span>Workflow, platform, failed step</span>
                  </div>
                </li>
                <li>
                  <span className="an-ic">🛠</span>
                  <div>
                    <strong>What to do</strong>
                    <span>Numbered next steps</span>
                  </div>
                </li>
                <li>
                  <span className="an-ic">🔎</span>
                  <div>
                    <strong>One tap</strong>
                    <span>Open the problem or the run in n8n / Zapier</span>
                  </div>
                </li>
                <li>
                  <span className="an-ic">━</span>
                  <div>
                    <strong>Clearly separated</strong>
                    <span>Dividers and #problem tags — no wall of text</span>
                  </div>
                </li>
              </ul>
            </div>
            <div className="lp-phone-stage reveal">
              <TelegramPhone />
            </div>
          </div>
        </section>

        <section id="agents" className="lp-section lp-dark">
          <div className="lp-split">
            <div className="reveal">
              <span className="lp-kicker">For AI agents</span>
              <h2>Copy. Paste. Let your agent fix it.</h2>
              <p className="lp-sub">Every problem becomes a ready brief — context, links, rules. Agents can also read it directly with a read-only token.</p>
              <pre className="lp-snippet">
                <code>{'curl -H "Authorization: Bearer wrm_agent_…" \\\n  https://your-monitor/api/agent/issues.md'}</code>
              </pre>
            </div>
            <div className="reveal">
              <AgentVisual />
            </div>
          </div>
        </section>

        <section className="lp-section">
          <div className="lp-head reveal">
            <span className="lp-kicker">Clear boundaries</span>
            <h2>What it does — and doesn’t.</h2>
          </div>
          <div className="does-grid">
            {[
              { ok: true, t: 'Watches every run', d: 'Failures and slow runs' },
              { ok: true, t: 'Explains in plain words', d: 'AI text always labelled' },
              { ok: true, t: 'Retries n8n', d: 'Temporary errors only' },
              { ok: true, t: 'Confirms the fix', d: 'Only a real success counts' },
              { ok: false, t: 'Edit your workflows', d: 'Your agent or you do that' },
              { ok: false, t: 'Show saved keys', d: 'Encrypted, never displayed' },
            ].map((x) => (
              <div key={x.t} className={`does-tile reveal ${x.ok ? 'does-yes' : 'does-no'}`}>
                <span className="does-ic">{x.ok ? <IconCheck size={18} /> : <IconX size={18} />}</span>
                <strong>{x.ok ? x.t : `Never: ${x.t.toLowerCase()}`}</strong>
                <span>{x.d}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="lp-section lp-tint">
          <div className="lp-head reveal">
            <span className="lp-kicker">Setup</span>
            <h2>Ready in three steps.</h2>
          </div>
          <ol className="setup3">
            <li className="reveal">
              <span className="s3-num">1</span>
              <IconKey size={22} />
              <strong>Add your keys</strong>
              <span>Telegram bot + optional Gemini</span>
            </li>
            <li className="reveal">
              <span className="s3-num">2</span>
              <IconNodes size={22} />
              <strong>Connect a workflow</strong>
              <span>Copy one ready-made step</span>
            </li>
            <li className="reveal">
              <span className="s3-num">3</span>
              <IconSend size={22} />
              <strong>Send a test</strong>
              <span>See the alert on your phone</span>
            </li>
          </ol>
          <div className="lp-center reveal">
            <a href={signedIn ? '#/setup' : cta.href} className="btn btn-primary btn-lg">
              {signedIn ? 'Open setup' : cta.label}
            </a>
          </div>
        </section>

        <section id="faq" className="lp-section">
          <div className="lp-head reveal">
            <span className="lp-kicker">Questions</span>
            <h2>Good to know.</h2>
          </div>
          <div className="faq">
            {FAQ.map((f) => (
              <details key={f.q} className="reveal">
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <Wordmark sub={false} />
        <span>Watches n8n and Zapier runs. Never edits them.</span>
        <a href={cta.href}>{cta.label} →</a>
      </footer>
    </div>
  );
}
