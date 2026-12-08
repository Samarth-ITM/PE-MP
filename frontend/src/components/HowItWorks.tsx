import { DemoPlayer } from './DemoPlayer.tsx';
import { alertDemo, keysDemo, n8nDemo, overviewDemo, zapierDemo } from './demos.tsx';
import { IconBolt, IconSend, IconShield, IconSparkle } from './Icons.tsx';

const STEPS = [
  {
    icon: <IconBolt size={20} />,
    title: 'Your automation runs',
    text: 'n8n or Zapier reports each run (or each failure) to the monitor’s private webhook address.',
  },
  {
    icon: <IconShield size={20} />,
    title: 'The monitor decides',
    text: 'It groups repeated failures into one problem, checks whether to retry, and removes passwords and tokens from error text.',
  },
  {
    icon: <IconSparkle size={20} />,
    title: 'It explains in plain language',
    text: 'Gemini (if you add a key) or built-in rules write what happened and what to check. AI text is always labelled.',
  },
  {
    icon: <IconSend size={20} />,
    title: 'You get one clear alert',
    text: 'A Telegram message when something needs you, and a “Fixed” message when a real run succeeds again.',
  },
];

export function HowItWorks() {
  return (
    <article className="page" aria-labelledby="learn-heading">
      <header className="page-hero">
        <p className="eyebrow">How it works</p>
        <h2 id="learn-heading">See the monitor in action</h2>
        <p className="lead">
          Short animated walkthroughs that show what happens when an automation fails, how to connect n8n and
          Zapier, and how to read an alert. They are illustrations, not recordings or live data. Each one is under
          a minute. Click one to play or pause.
        </p>
      </header>

      <ol className="flow-steps" aria-label="What happens, step by step">
        {STEPS.map((s, i) => (
          <li key={s.title} className="flow-step rise" style={{ animationDelay: `${i * 90}ms` }}>
            <span className="flow-step-icon">{s.icon}</span>
            <span className="flow-step-num">{i + 1}</span>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
          </li>
        ))}
      </ol>

      <section aria-labelledby="videos-main" className="section">
        <h2 id="videos-main" className="section-title">Start here</h2>
        <div className="demo-solo">
        <DemoPlayer
          id="vid-overview"
          title="What the monitor does (23 seconds)"
          summary="A run fails, you get one alert with what to check, and a “Fixed” message when it works again."
          scenes={overviewDemo}
          autoPlay
        />
        </div>
      </section>

      <section aria-labelledby="videos-connect" className="section">
        <h2 id="videos-connect" className="section-title">Connect your automations</h2>
        <div className="demo-grid">
          <DemoPlayer
            id="vid-n8n"
            title="Connect n8n (26 seconds)"
            summary="One “Error alerts” workflow with an Error Trigger and an HTTP Request reports every failure."
            scenes={n8nDemo}
          />
          <DemoPlayer
            id="vid-zapier"
            title="Connect Zapier (22 seconds)"
            summary="A Custom Request step reports successes; a “New Zap Error” Zap reports failures."
            scenes={zapierDemo}
          />
        </div>
        <p className="muted">
          Exact values to copy (addresses, headers and body) are on the <a href="#/setup">Setup</a> page.
        </p>
      </section>

      <section aria-labelledby="videos-use" className="section">
        <h2 id="videos-use" className="section-title">Day to day</h2>
        <div className="demo-grid">
          <DemoPlayer
            id="vid-alert"
            title="Reading a Telegram alert (19 seconds)"
            summary="Which lines are facts from the monitor, and which are the plain-language explanation."
            scenes={alertDemo}
          />
          <DemoPlayer
            id="vid-keys"
            title="Use your own Gemini and Telegram keys (15 seconds)"
            summary="Paste a key on the API keys page. It is checked, encrypted, and never shown again."
            scenes={keysDemo}
          />
        </div>
      </section>

      <section aria-labelledby="good-to-know" className="section">
        <h2 id="good-to-know" className="section-title">Good to know</h2>
        <div className="card">
          <ul className="simple-list">
            <li>
              <strong>What it does not do:</strong> it does not build, edit or fix your workflows. It watches the
              runs they report and tells you when something needs you.
            </li>
            <li>
              <strong>When Gemini is off or slow:</strong> you still get the problem and the alert, with a built-in
              explanation labelled “not written by AI”. The monitor waits at most a few seconds for Gemini.
            </li>
            <li>
              <strong>Retries:</strong> for temporary errors the monitor can ask an n8n workflow to run again, if
              its retry address is set up (see Setup). Zapier cannot re-run a failed Zap from outside, so Zapier
              problems are not retried automatically. A retry is never counted as a fix.
            </li>
            <li>
              <strong>Fixed means fixed:</strong> a problem closes on its own only when a real successful run is
              reported, or when you close it by hand.
            </li>
            <li>
              <strong>What must be running:</strong> the monitor and this dashboard on your computer, plus the
              webhook tunnel if your n8n or Zapier runs in the cloud. Start them all with <code>./start.sh</code>.
            </li>
          </ul>
        </div>
      </section>
    </article>
  );
}
