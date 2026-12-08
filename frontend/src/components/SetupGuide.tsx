import { useState, type ReactNode } from 'react';
import type { MonitorApi } from '../api/client.ts';
import type { SetupStatus, SetupTestResult } from '../types/api.ts';
import { formatRelative, formatTimestamp } from '../utils/format.ts';
import { Pill } from './ui.tsx';

export interface SetupGuideProps {
  status: SetupStatus;
  api: MonitorApi;
  onRecheck: () => void;
  now: number;
}

function Check({ ok, okText, notText }: { ok: boolean; okText: string; notText: string }) {
  return <Pill tone={ok ? 'ok' : 'warn'}>{ok ? `✓ ${okText}` : notText}</Pill>;
}

interface StepProps {
  n: number;
  title: string;
  required: 'Required' | 'Optional' | 'Required: n8n or Zapier';
  done: boolean;
  need: ReactNode;
  why: string;
  children: ReactNode;
  success: ReactNode;
  ifFails: ReactNode;
}

function Step({ n, title, required, done, need, why, children, success, ifFails }: StepProps) {
  return (
    <li className={`card setup-step ${done ? 'step-done' : ''}`} aria-labelledby={`step-${n}-title`}>
      <div className="step-head">
        <span className="step-num" aria-hidden="true">
          {done ? '✓' : n}
        </span>
        <div className="step-title">
          <h3 id={`step-${n}-title`}>
            <span className="visually-hidden">Step {n}: </span>
            {title}
          </h3>
          <div className="pill-row">
            <Pill tone={required === 'Optional' ? 'neutral' : 'info'}>{required}</Pill>
            {done ? <Pill tone="ok">Done</Pill> : <Pill tone="warn">Not done yet</Pill>}
          </div>
        </div>
      </div>
      <div className="step-body">
        <dl className="step-facts">
          <dt>You need</dt>
          <dd>{need}</dd>
          <dt>Why</dt>
          <dd>{why}</dd>
        </dl>
        {children}
        <dl className="step-facts step-outcomes">
          <dt>Success looks like</dt>
          <dd>{success}</dd>
          <dt>If it does not work</dt>
          <dd>{ifFails}</dd>
        </dl>
      </div>
    </li>
  );
}

function EnvBlock({ lines }: { lines: string[] }) {
  return (
    <pre className="code-block" aria-label="Settings to add">
      {lines.join('\n')}
    </pre>
  );
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-block">
      <pre className="code-block" aria-label={label}>
        {text}
      </pre>
      <button
        type="button"
        className="btn btn-secondary btn-small"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false)
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function TestButton({ label, run }: { label: string; run: () => Promise<SetupTestResult> }) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<SetupTestResult | null>(null);
  return (
    <div className="test-area">
      <button
        type="button"
        className="btn btn-primary"
        disabled={pending}
        onClick={() => {
          setPending(true);
          setResult(null);
          run()
            .then(setResult, (err: unknown) =>
              setResult({ ok: false, message: err instanceof Error ? err.message : 'The test failed.' })
            )
            .finally(() => setPending(false));
        }}
      >
        {pending ? 'Testing…' : label}
      </button>
      {result ? (
        <p className={`banner ${result.ok ? 'banner-ok' : 'banner-error'}`} role="status">
          {result.message}
        </p>
      ) : null}
    </div>
  );
}

function testCommand(origin: string, platform: 'n8n' | 'zapier', nowIso: string): string {
  const secretName = platform === 'n8n' ? 'YOUR_N8N_WEBHOOK_SECRET' : 'YOUR_ZAPIER_WEBHOOK_SECRET';
  const body =
    platform === 'n8n'
      ? `{"workflowId":"setup-test","workflowName":"Setup test (n8n)","executionId":"setup-test-${nowIso}","status":"success","startedAt":"${nowIso}"}`
      : `{"zapId":"setup-test","zapName":"Setup test (Zapier)","executionId":"setup-test-${nowIso}","status":"success","startedAt":"${nowIso}"}`;
  return [
    `curl -X POST ${origin}/webhooks/${platform} \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "x-webhook-secret: ${secretName}" \\`,
    `  -d '${body}'`,
  ].join('\n');
}

export function SetupGuide({ status, api, onRecheck, now }: SetupGuideProps) {
  const origin = window.location.origin;
  const hosted = status.hosting?.hosted ?? false;
  const webhookBase = status.hosting?.webhookBaseUrl ?? origin;
  const n8nUrl = `${webhookBase}/webhooks/n8n`;
  const zapierUrl = `${webhookBase}/webhooks/zapier`;
  // Where settings are changed, and what to do after changing one.
  const where = hosted ? <strong>{status.hosting?.settingsPlace}</strong> : <code>backend/.env</code>;
  const applyIt = hosted ? 'save (the monitor restarts by itself in about a minute)' : 'restart the backend';
  const nowIso = new Date(now).toISOString();
  const anyEvents = status.n8n.eventsReceived + status.zapier.eventsReceived > 0;
  const testPlatform = status.n8n.secretConfigured || !status.zapier.secretConfigured ? 'n8n' : 'zapier';
  const n8nRetries = status.retries.n8nWorkflowCallbackCount ?? 0;
  const zapierRetries = status.retries.zapierWorkflowCallbackCount ?? 0;

  const n8nBody = `{
  "workflow": { "id": "{{ $json.workflow.id }}", "name": "{{ $json.workflow.name }}" },
  "execution": {
    "id": "{{ $json.execution.id }}",
    "status": "error",
    "startedAt": "{{ $now.toISO() }}",
    "lastNodeExecuted": "{{ $json.execution.lastNodeExecuted }}",
    "error": { "message": "{{ $json.execution.error.message }}" }
  }
}`;

  const zapierBody = `zapId          → your Zap's name or number (stays the same every run)
zapName        → the name you want to see in the dashboard
executionId    → something unique per run, e.g. the Zap's run timestamp
status         → success  or  failed
startedAt      → the run time (Zapier's "Zap Meta Utc Iso" field)
errorMessage   → (optional) the error text
failedStep     → (optional) the name of the step that failed`;

  return (
    <article className="page" aria-labelledby="setup-heading">
      <header className="page-header">
        <p className="eyebrow">Getting started</p>
        <h2 id="setup-heading">Set up the monitor</h2>
        <p className="lead">
          The monitor watches your n8n workflows and Zaps. When one fails or runs late, it explains what
          happened here and sends you a Telegram message. It never changes your automations.
        </p>
        <div className="progress-line" aria-label="Setup progress">
          <Check ok={status.telegram.ready} okText="Telegram" notText="Telegram missing" />
          <Check
            ok={status.n8n.secretConfigured || status.zapier.secretConfigured}
            okText="Platform connected"
            notText="No platform connected"
          />
          <Check ok={anyEvents} okText="Events received" notText="No events yet" />
          <Check ok={status.ai.configured} okText="Gemini" notText="Gemini off (optional)" />
        </div>
        <div className="setup-shortcuts">
          <a className="shortcut-card" href="#/">
            <span className="shortcut-icon" aria-hidden="true">▶</span>
            <span>
              <strong>Watch first</strong>
              <span>Short animated walkthroughs: connect n8n, connect Zapier, read an alert.</span>
            </span>
          </a>
          <a className="shortcut-card" href="#/keys">
            <span className="shortcut-icon" aria-hidden="true">🔑</span>
            <span>
              <strong>Paste keys instead of editing files</strong>
              <span>Gemini and Telegram keys can be saved on the API keys page. No restart needed.</span>
            </span>
          </a>
        </div>
      </header>

      <aside className="banner banner-warn" aria-label="Security notice">
        <strong>Signed in only.</strong> Every page here needs your account. n8n and Zapier reach the monitor
        only through the two addresses ending in <code>/webhooks/n8n</code> and <code>/webhooks/zapier</code>,
        protected by your webhook secret. Use HTTPS whenever the monitor is reachable from the internet.
      </aside>

      <section className="card before-start" aria-labelledby="before-heading">
        <h3 id="before-heading">Before you start: where settings go</h3>
        {hosted ? (
          <ol className="howto">
            <li>
              This monitor is hosted. Its settings are in {where}. Gemini and Telegram keys are easiest on the{' '}
              <a href="#/keys">API keys</a> page instead.
            </li>
            <li>
              The webhook secrets for n8n and Zapier were created when the monitor was set up. Copy them from{' '}
              {where}.
            </li>
            <li>
              After changing a setting there, save. The monitor restarts by itself in about a minute. Then press{' '}
              <button type="button" className="link-button" onClick={onRecheck}>
                check again
              </button>
              . This page only shows <em>whether</em> a setting exists, never its value.
            </li>
          </ol>
        ) : (
          <ol className="howto">
            <li>
              All settings live in one text file on the computer running the monitor:{' '}
              <code>backend/.env</code> inside the project folder (next to <code>backend/package.json</code>).
              If it does not exist yet, copy <code>backend/.env.example</code> to <code>backend/.env</code>.
            </li>
            <li>Open it in any text editor, add or change a line, and save. Each line looks like <code>NAME=value</code>, with no spaces around the <code>=</code>.</li>
            <li>
              Restart the backend so it reads the file: in the terminal where it is running, press{' '}
              <kbd>Ctrl</kbd>+<kbd>C</kbd>, then run <code>npm start</code> from the <code>backend</code> folder.
            </li>
            <li>
              Come back here and press{' '}
              <button type="button" className="link-button" onClick={onRecheck}>
                check again
              </button>
              . This page only shows <em>whether</em> a setting exists. It never shows the value, and it
              cannot change the file for you.
            </li>
          </ol>
        )}
        <p className="muted small">Never paste keys or tokens into chats, emails, or screenshots.</p>
      </section>

      <ol className="setup-steps">
        <Step
          n={1}
          title="Turn on Gemini explanations"
          required="Optional"
          done={status.ai.configured}
          need="A free Gemini API key."
          why="Gemini rewrites error messages in plain language. Without it, the monitor still works and uses built-in explanations."
          success={<>The check below says “AI ready”, and “Test the AI connection” reports a valid explanation.</>}
          ifFails={
            <>
              Check the key and the model name for typos, then {applyIt}. While it fails, built-in
              explanations are used automatically, so nothing breaks.
            </>
          }
        >
          <ol className="howto">
            <li>
              Go to <strong>aistudio.google.com</strong>, sign in, and choose <em>Get API key</em> → <em>Create API key</em>.
            </li>
            <li>
              Easiest: paste it on the <a href="#/keys">API keys</a> page (checked and saved right away). Or add
              these three settings to {where}, then {applyIt}:
            </li>
          </ol>
          <EnvBlock lines={['AI_PROVIDER=gemini', 'AI_MODEL=gemini-3.1-flash-lite', 'GEMINI_API_KEY=paste-your-key-here']} />
          <p className="muted small">
            <code>AI_MODEL</code> can be any Gemini model your key can use; the model name is shown in AI Studio.
          </p>
          <div className="check-row">
            <Check
              ok={status.ai.configured}
              okText={`AI ready (${status.ai.model ?? 'model set'})`}
              notText="Not set up: built-in explanations in use"
            />
          </div>
          {status.ai.configured ? <TestButton label="Test the AI connection" run={() => api.testAi()} /> : null}
        </Step>

        <Step
          n={2}
          title="Connect Telegram"
          required="Required"
          done={status.telegram.ready}
          need="The Telegram app and a few minutes to create a bot."
          why="Telegram is where the monitor sends you a message when something breaks."
          success={<>Both checks below show ✓. You will send a real test message in step 7.</>}
          ifFails={
            <>
              Check the token and chat ID for typos (no spaces or quotes). If you set them in {where} rather
              than on the API keys page, {applyIt}.
            </>
          }
        >
          <ol className="howto">
            <li>
              In Telegram, search for <strong>@BotFather</strong>, send <code>/newbot</code>, and follow the
              questions. Copy the <em>token</em> it gives you.
            </li>
            <li>
              Open a chat with your new bot and press <em>Start</em> (or send <code>/start</code>). Bots cannot
              message you until you do this.
            </li>
            <li>
              Find your chat ID: in a browser, open{' '}
              <code>https://api.telegram.org/bot&lt;your-token&gt;/getUpdates</code> and copy the number shown
              after <code>"chat":{'{'}"id":</code>.
            </li>
            <li>
              Easiest: paste both on the <a href="#/keys">API keys</a> page (checked and saved right away). Or add
              both to {where}, then {applyIt}:
            </li>
          </ol>
          <EnvBlock
            lines={[
              'TELEGRAM_BOT_TOKEN=paste-your-bot-token',
              'TELEGRAM_DEFAULT_CHAT_ID=paste-your-chat-id',
              'ALERT_TIMEZONE=UTC          # optional, e.g. Asia/Kolkata',
              'DASHBOARD_URL=              # optional, your private dashboard address',
            ]}
          />
          <div className="check-row">
            <Check ok={status.telegram.botTokenConfigured} okText="Bot token saved" notText="Bot token missing" />
            <Check ok={status.telegram.defaultChatConfigured} okText="Chat ID saved" notText="Chat ID missing" />
            <Pill tone="neutral">Alert times: {status.telegram.timeZone}</Pill>
          </div>
        </Step>

        <Step
          n={3}
          title="Connect n8n"
          required="Required: n8n or Zapier"
          done={status.n8n.secretConfigured}
          need={hosted ? 'An n8n account.' : 'An n8n account, and a public HTTPS address for this monitor that n8n can reach.'}
          why="Your n8n workflows report failures (and, optionally, successes) to the monitor through a secured web address called a webhook."
          success={<>The check below shows ✓, and in step 5 an n8n event appears.</>}
          ifFails={
            <>
              “401” in n8n means the secret in n8n does not match <code>N8N_WEBHOOK_SECRET</code>. “503” means
              the secret is missing from {where}. No response at all means n8n cannot reach the address
              {hosted ? '. A free server can take a minute to wake up, so turn on Retry On Fail in that node.' : '.'}
            </>
          }
        >
          {hosted ? (
            <ol className="howto">
              <li>
                Copy <code>N8N_WEBHOOK_SECRET</code> from {where}. It was created for you.
              </li>
              <li>
                In n8n, create a workflow that starts with an <strong>Error Trigger</strong>. In each workflow
                you want watched, open <em>Settings</em> → <em>Error workflow</em> and pick it.
              </li>
              <li>
                Add an <strong>HTTP Request</strong> node after the Error Trigger: Method <code>POST</code>, the URL
                below, Authentication <em>Header Auth</em> with name <code>x-webhook-secret</code> and the secret as
                the value.
              </li>
            </ol>
          ) : (
            <>
              <ol className="howto">
                <li>
                  Choose a long random password (the <em>webhook secret</em>), add it to <code>backend/.env</code>,
                  and restart:
                </li>
              </ol>
              <EnvBlock lines={['N8N_WEBHOOK_SECRET=make-up-a-long-random-password']} />
              <ol className="howto" start={2}>
                <li>
                  Make the monitor reachable from the internet over HTTPS (your hosting's address, or a tunnel
                  such as ngrok). Forward only <code>/webhooks/n8n</code> and <code>/webhooks/zapier</code>.
                </li>
                <li>
                  In n8n, create a workflow that starts with an <strong>Error Trigger</strong>. In each workflow
                  you want watched, open <em>Settings</em> → <em>Error workflow</em> and pick it.
                </li>
                <li>
                  Add an <strong>HTTP Request</strong> node after the Error Trigger: Method <code>POST</code>, the URL
                  below (with your public address), Authentication <em>Header Auth</em> with name{' '}
                  <code>x-webhook-secret</code> and your secret as the value.
                </li>
              </ol>
            </>
          )}
          <CopyBlock label="n8n webhook URL" text={hosted ? n8nUrl : 'https://your-public-address/webhooks/n8n'} />
          <p>Send this JSON body:</p>
          <CopyBlock label="n8n request body" text={n8nBody} />
          <p className="muted small">
            To let the monitor confirm a fix, also add an HTTP Request node at the end of each watched workflow
            with <code>"status": "success"</code> and the same workflow fields.
          </p>
          <div className="check-row">
            <Check ok={status.n8n.secretConfigured} okText="n8n secret saved" notText="n8n secret missing" />
          </div>
        </Step>

        <Step
          n={4}
          title="Connect Zapier"
          required="Required: n8n or Zapier"
          done={status.zapier.secretConfigured}
          need={hosted ? 'A Zapier account that can use Webhooks by Zapier.' : 'A Zapier account that can use Webhooks by Zapier, and the same public HTTPS address.'}
          why="Your Zaps report each run to the monitor through the Zapier webhook address."
          success={<>The check below shows ✓, and in step 5 a Zapier event appears.</>}
          ifFails={
            <>
              Zapier shows the monitor's reply in the step's test result. “401” means the header secret does not
              match <code>ZAPIER_WEBHOOK_SECRET</code>. “400” names the missing field.
            </>
          }
        >
          {hosted ? (
            <ol className="howto">
              <li>
                Copy <code>ZAPIER_WEBHOOK_SECRET</code> from {where}. It was created for you.
              </li>
              <li>
                Add a <strong>Webhooks by Zapier → Custom Request</strong> step: Method <code>POST</code>, the URL
                below.
              </li>
            </ol>
          ) : (
            <>
              <ol className="howto">
                <li>Choose a different long random password, add it to <code>backend/.env</code>, and restart:</li>
              </ol>
              <EnvBlock lines={['ZAPIER_WEBHOOK_SECRET=make-up-another-long-random-password']} />
              <ol className="howto" start={2}>
                <li>
                  Add a <strong>Webhooks by Zapier → Custom Request</strong> step: Method <code>POST</code>, the URL
                  below (with your public address).
                </li>
              </ol>
            </>
          )}
          <CopyBlock label="Zapier webhook URL" text={hosted ? zapierUrl : 'https://your-public-address/webhooks/zapier'} />
          <ol className="howto" start={3}>
            <li>
              Headers: <code>Content-Type</code> = <code>application/json</code>, and <code>x-webhook-secret</code>{' '}
              = your Zapier secret.
            </li>
            <li>Data: a JSON object with these fields:</li>
          </ol>
          <pre className="code-block" aria-label="Zapier fields">{zapierBody}</pre>
          <p className="muted small">
            For crashes in other Zaps, make a separate Zap with the trigger <strong>Zapier Manager → New Zap
            Error</strong> that sends the same request with <code>status</code> = <code>failed</code>.
          </p>
          <div className="check-row">
            <Check ok={status.zapier.secretConfigured} okText="Zapier secret saved" notText="Zapier secret missing" />
          </div>
        </Step>

        <Step
          n={5}
          title="Send a test event"
          required="Required"
          done={anyEvents}
          need="Step 3 or 4 finished."
          why="This proves events reach the monitor and that the secret matches."
          success={<>The reply contains <code>"accepted":true</code>.</>}
          ifFails={
            <>
              <code>401</code>: the secret in the command is wrong. <code>503</code>: that platform's secret is
              not in {where}.{' '}
              {hosted
                ? 'A long wait: the free server is waking up; try again in a minute.'
                : '“Connection refused”: the backend is not running.'}
            </>
          }
        >
          <p>
            Easiest: run one of your watched automations once. Or paste this into a terminal
            {hosted ? '' : ' on the computer running the monitor'} after replacing <code>{testPlatform === 'n8n' ? 'YOUR_N8N_WEBHOOK_SECRET' : 'YOUR_ZAPIER_WEBHOOK_SECRET'}</code>{' '}
            with your secret:
          </p>
          <CopyBlock label="test command" text={testCommand(webhookBase, testPlatform, nowIso)} />
          <p className="muted small">
            This adds a harmless automation called “Setup test” to the dashboard. That is expected.
          </p>
        </Step>

        <Step
          n={6}
          title="Check that the event arrived"
          required="Required"
          done={anyEvents}
          need="Step 5 done."
          why="If the event shows up here, everything between your platform and the monitor works."
          success={<>The count below is above 0, and the automation appears on the Overview page.</>}
          ifFails={<>Press “Check again”. If the count stays at 0, repeat step 5 and read the reply it gives.</>}
        >
          <ul className="simple-list">
            <li>
              n8n events received: <strong>{status.n8n.eventsReceived}</strong>
              {status.n8n.lastEventAt
                ? ` (latest ${formatRelative(status.n8n.lastEventAt, now)}, ${formatTimestamp(status.n8n.lastEventAt)})`
                : ''}
            </li>
            <li>
              Zapier events received: <strong>{status.zapier.eventsReceived}</strong>
              {status.zapier.lastEventAt
                ? ` (latest ${formatRelative(status.zapier.lastEventAt, now)}, ${formatTimestamp(status.zapier.lastEventAt)})`
                : ''}
            </li>
          </ul>
          <div className="button-row">
            <button type="button" className="btn btn-secondary" onClick={onRecheck}>
              Check again
            </button>
            {anyEvents ? (
              <a className="btn btn-secondary" href="#/dashboard">
                Open the Overview
              </a>
            ) : null}
          </div>
        </Step>

        <Step
          n={7}
          title="Send a Telegram test message"
          required="Required"
          done={false}
          need="Step 2 done."
          why="A real message proves alerts will reach your phone."
          success={<>A message starting “Test message - no action needed” arrives in your Telegram chat.</>}
          ifFails={
            <>
              “chat not found”: open your bot and press Start, then check the chat ID. “Unauthorized”: the bot
              token is wrong. You can test again after 15 seconds.
            </>
          }
        >
          {status.telegram.ready ? (
            <TestButton label="Send a Telegram test message" run={() => api.testTelegram()} />
          ) : (
            <p className="muted">Finish step 2 first, then press “check again”.</p>
          )}
        </Step>
      </ol>

      <section className="card" aria-labelledby="optional-heading">
        <h3 id="optional-heading">Optional: automatic retries</h3>
        <p>
          For temporary errors (such as a service being briefly unavailable) the monitor can ask n8n to run
          the automation again, up to 2 times. It does this by calling the workflow’s own production webhook
          (HTTPS), set in {where} as <code>RETRY_CALLBACK_WORKFLOWS_JSON</code> for one
          workflow or <code>RETRY_CALLBACK_URL_N8N</code> for all n8n workflows.
        </p>
        <p>
          <strong>Zapier:</strong> Zapier cannot re-run a failed Zap run from outside, so Zapier retries stay
          off. Failed Zap runs are still detected, explained and alerted.
        </p>
        <p>
          <strong>A retry is not a fix.</strong> A problem only closes when a successful run is reported.
        </p>
        <div className="check-row">
          <Check
            ok={n8nRetries > 0 || status.retries.n8nCallbackConfigured}
            okText={
              status.retries.n8nCallbackConfigured
                ? 'n8n retries on (all workflows)'
                : `n8n retries on (${n8nRetries} workflow${n8nRetries === 1 ? '' : 's'})`
            }
            notText="n8n retries off"
          />
          <Check
            ok={zapierRetries > 0 || status.retries.zapierCallbackConfigured}
            okText="Zapier retries on"
            notText="Zapier retries off"
          />
        </div>
      </section>
    </article>
  );
}
