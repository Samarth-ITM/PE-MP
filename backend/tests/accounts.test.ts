import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import type http from 'node:http';
import test from 'node:test';
import { createBackendRuntime } from '../src/app.js';
import { runMigrations } from '../src/db/migrations.js';
import type { FetchLike } from '../src/services/aiSummaryService.js';
import { alertButtons, formatTelegramAlertMessage } from '../src/services/alertFormatter.js';
import { isPublicHttpsUrl, platformRunUrl } from '../src/services/links.js';
import { TelegramService } from '../src/services/telegramService.js';
import type { Logger } from '../src/utils/logger.js';

const logs: string[] = [];
const logger = {
  debug: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  info: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  warn: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  error: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
} as unknown as Logger;

const ZAP_SECRET = 'zapier-test-secret-value-123456';
const PASSWORD = 'correct horse battery';

async function start(auth: { enabled: boolean; allowSignup: boolean; ownerSetupCode?: string | null } = { enabled: true, allowSignup: false }) {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const telegram: Array<Record<string, unknown>> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (String(url).includes('telegram.test')) {
      telegram.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    throw new Error('ai offline');
  };
  const runtime = await createBackendRuntime({
    db,
    logger,
    zapierWebhookSecret: ZAP_SECRET,
    aiConfig: { provider: 'disabled', model: null, endpoint: null, apiKey: null, timeoutMs: 100 },
    telegramConfig: {
      botToken: '123456:TEST_TOKEN_aaaaaaaaaaaaaaaaaaaa',
      defaultChatId: '42',
      apiBaseUrl: 'https://telegram.test',
      timeoutMs: 1000,
      dashboardUrl: 'https://monitor.example.com',
      n8nBaseUrl: 'https://team.app.n8n.cloud',
    },
    fetchImpl,
    keyFilePath: null,
    auth,
  });
  const server = await new Promise<http.Server>((resolve) => {
    const s = runtime.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  const base = `http://127.0.0.1:${addr.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text(), cookie: res.headers.get('set-cookie'), type: res.headers.get('content-type') };
  };
  return { db, telegram, call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const cookieOf = (setCookie: string | null) => (setCookie ?? '').split(';')[0];

test('login: first account owns the monitor, passwords are hashed, and /api needs a session', async () => {
  const t = await start();
  try {
    assert.equal((await t.call('GET', '/api/workflows')).status, 401);
    let status = JSON.parse((await t.call('GET', '/api/auth/status')).text);
    assert.deepEqual(status, { user: null, needsFirstAccount: true, signupOpen: true, isOwner: false, setupCodeRequired: false });

    assert.equal((await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'bad', password: PASSWORD })).status, 400);
    assert.equal((await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: 'short' })).status, 400);
    const signup = await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'Sam@Example.com', password: PASSWORD });
    assert.equal(signup.status, 201);
    assert.match(signup.cookie ?? '', /^wrm_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
    const owner = cookieOf(signup.cookie);

    // Password and session token are stored only as hashes.
    const row = (await t.db.get('SELECT email, password_hash FROM users')) as { email: string; password_hash: string };
    assert.equal(row.email, 'sam@example.com');
    assert.match(row.password_hash, /^scrypt\$/);
    assert.equal(row.password_hash.includes(PASSWORD), false);
    const sess = (await t.db.get('SELECT token_hash FROM sessions')) as { token_hash: string };
    assert.equal(owner.includes(sess.token_hash), false);

    // Signed in: the API works. A second signup is refused (the monitor has an owner).
    assert.equal((await t.call('GET', '/api/workflows', undefined, { cookie: owner })).status, 200);
    assert.equal((await t.call('POST', '/api/auth/signup', { name: 'Eve', email: 'eve@example.com', password: PASSWORD })).status, 403);

    // Wrong password: generic message; right password: new session.
    const wrong = await t.call('POST', '/api/auth/login', { email: 'sam@example.com', password: 'wrong password!' });
    assert.equal(wrong.status, 401);
    assert.match(wrong.text, /Email or password is incorrect/);
    assert.equal((await t.call('POST', '/api/auth/login', { email: 'nobody@example.com', password: PASSWORD })).status, 401);
    const login = await t.call('POST', '/api/auth/login', { email: 'SAM@example.com', password: PASSWORD });
    assert.equal(login.status, 200);
    const second = cookieOf(login.cookie);
    status = JSON.parse((await t.call('GET', '/api/auth/status', undefined, { cookie: second })).text);
    assert.equal(status.user.email, 'sam@example.com');
    assert.equal(status.user.password_hash, undefined);

    // Logout ends that session only.
    await t.call('POST', '/api/auth/logout', undefined, { cookie: second });
    assert.equal((await t.call('GET', '/api/workflows', undefined, { cookie: second })).status, 401);
    assert.equal((await t.call('GET', '/api/workflows', undefined, { cookie: owner })).status, 200);

    // Repeated wrong passwords are slowed down.
    for (let i = 0; i < 8; i++) await t.call('POST', '/api/auth/login', { email: 'sam@example.com', password: `nope-${i}-xxxxx` });
    assert.equal((await t.call('POST', '/api/auth/login', { email: 'sam@example.com', password: PASSWORD })).status, 429);

    // Webhooks still use their own secret, not a login.
    const hook = await t.call('POST', '/webhooks/zapier', { zap: { id: 'z1', title: 'Z' }, attempt: { id: 'a1', status: 'success', startedAt: '2026-01-01T00:00:00.000Z' } }, { 'x-webhook-secret': ZAP_SECRET });
    assert.equal(hook.status, 201);
    assert.equal(logs.join('\n').includes(PASSWORD), false);
  } finally {
    await t.close();
  }
});

test('origin guard: the dashboard address may differ from the API host (static site rewrite)', async () => {
  const t = await start();
  try {
    // A foreign page is refused before anything is created.
    const foreign = await t.call('POST', '/api/auth/signup', { name: 'Eve', email: 'eve@example.com', password: PASSWORD },
      { Origin: 'https://evil.example' });
    assert.equal(foreign.status, 403);
    assert.equal(JSON.parse((await t.call('GET', '/api/auth/status')).text).needsFirstAccount, true);
    // The dashboard (DASHBOARD_URL) forwards /api/* to this API: Origin is the dashboard, Host is the API.
    const viaDashboard = await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: PASSWORD },
      { Origin: 'https://monitor.example.com' });
    assert.equal(viaDashboard.status, 201);
  } finally {
    await t.close();
  }
});

test('agents: copyable brief and read-only token access, with secrets removed', async () => {
  const t = await start();
  try {
    const owner = cookieOf((await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: PASSWORD })).cookie);
    for (let i = 1; i <= 3; i++) {
      await t.call(
        'POST',
        '/webhooks/zapier',
        {
          zap: { id: 'zap-1', title: 'CRM Sync' },
          attempt: { id: `run-${i}`, status: 'failed', startedAt: `2026-01-01T00:0${i}:00.000Z` },
          error: { message: 'HTTP 503 upstream down api_key=sk_live_SECRETVALUE123456' },
        },
        { 'x-webhook-secret': ZAP_SECRET }
      );
    }
    const md = await t.call('GET', '/api/agent/issues/1.md', undefined, { cookie: owner });
    assert.equal(md.status, 200);
    assert.match(md.type ?? '', /text\/markdown/);
    assert.match(md.text, /^# Problem #1: External service unavailable — open/);
    assert.match(md.text, /\*\*Workflow:\*\* "CRM Sync"/);
    assert.match(md.text, /\*\*Failed step:\*\* not reported by Zapier/);
    assert.match(md.text, /Monitor page:\*\* https:\/\/monitor\.example\.com\/#\/incidents\/1/);
    assert.match(md.text, /## Instructions for the AI agent/);
    assert.match(md.text, /Never ask anyone to paste passwords/);
    assert.equal(md.text.includes('SECRETVALUE'), false);

    // No session, no token: refused.
    assert.equal((await t.call('GET', '/api/agent/issues.md')).status, 401);
    // Create a token (shown once); it reads issues but cannot change anything.
    const created = JSON.parse((await t.call('POST', '/api/agent/tokens', { label: 'Claude' }, { cookie: owner })).text);
    assert.match(created.token, /^wrm_agent_/);
    const auth = { authorization: `Bearer ${created.token}` };
    const list = await t.call('GET', '/api/agent/issues', undefined, auth);
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.text).issues.length, 1);
    assert.equal((await t.call('GET', '/api/workflows', undefined, auth)).status, 401);
    assert.equal((await t.call('POST', '/api/incidents/1/acknowledge', {}, auth)).status, 401);
    assert.equal((await t.call('GET', '/api/agent/tokens', undefined, auth)).status, 401);
    const stored = (await t.db.get('SELECT token_hash, token_hint FROM agent_tokens')) as { token_hash: string; token_hint: string };
    assert.notEqual(stored.token_hash, created.token);
    assert.equal(stored.token_hint, created.token.slice(-4));
    const tokens = JSON.parse((await t.call('GET', '/api/agent/tokens', undefined, { cookie: owner })).text).tokens;
    assert.equal(tokens[0].token, undefined);
    // Revoked tokens stop working.
    await t.call('DELETE', `/api/agent/tokens/${created.record.id}`, undefined, { cookie: owner });
    assert.equal((await t.call('GET', '/api/agent/issues', undefined, auth)).status, 401);

    // Telegram alert carries the deep link and tap buttons (public https only).
    assert.equal(t.telegram.length, 1);
    const sent = t.telegram[0] as { text: string; reply_markup?: { inline_keyboard: Array<Array<{ text: string; url: string }>> } };
    assert.match(sent.text, /🔎 Full details: https:\/\/monitor\.example\.com\/#\/incidents\/1/);
    assert.deepEqual(sent.reply_markup?.inline_keyboard[0].map((b) => b.url), [
      'https://monitor.example.com/#/incidents/1',
      'https://zapier.com/app/history',
    ]);
  } finally {
    await t.close();
  }
});

test('links: n8n run links, public-only buttons, and text-only resend when Telegram refuses buttons', async () => {
  assert.equal(platformRunUrl({ n8nBaseUrl: 'https://team.app.n8n.cloud' }, 'n8n', 'AbC123', '45'), 'https://team.app.n8n.cloud/workflow/AbC123/executions/45');
  assert.equal(platformRunUrl({ n8nBaseUrl: 'https://team.app.n8n.cloud' }, 'n8n', 'AbC123', 'not-a-number'), 'https://team.app.n8n.cloud/workflow/AbC123');
  assert.equal(platformRunUrl({}, 'n8n', 'AbC123', '45'), null);
  assert.equal(isPublicHttpsUrl('http://localhost:5173/#/incidents/1'), false);
  assert.equal(isPublicHttpsUrl('https://127.0.0.1/x'), false);
  assert.equal(isPublicHttpsUrl('https://192.168.1.5/x'), false);
  assert.equal(isPublicHttpsUrl('https://monitor.example.com/#/incidents/1'), true);

  const incident = {
    id: 4, workflowId: 1, incidentType: 'FAILURE', errorCategory: 'http_503', status: 'OPEN', severity: 'CRITICAL', failureCount: 3,
    firstFailureAt: '2026-01-01T00:00:00.000Z', latestFailureAt: '2026-01-01T00:05:00.000Z', aiSummary: null, aiSummaryStatus: null,
    aiExplanation: null, sanitizedDiagnosticError: null, failedStep: 'HTTP Request', acknowledgedAt: null, resolvedAt: null,
    resolutionMethod: null, recoveryExecutionId: null, lastAlertAt: null, lastAlertSeverity: null, createdAt: '', updatedAt: '',
  } as const;
  const workflow = { id: 1, sourcePlatform: 'n8n', externalWorkflowId: 'AbC123', name: 'Leads', notificationDestination: null } as never;
  const ctx = {
    incident: incident as never, workflow,
    explanation: { whatHappened: 'It failed.', impact: 'Leads were not saved.', nextSteps: ['Check the HTTP Request step.'], uncertainty: null, source: 'RULES' } as never,
    retryState: null, triggerReason: 'critical_incident' as const, timeZone: 'Asia/Kolkata',
    dashboardUrl: 'http://localhost:5173', n8nBaseUrl: 'https://team.app.n8n.cloud', externalExecutionId: '45',
  };
  const text = formatTelegramAlertMessage(ctx);
  assert.match(text, /🔎 Full details: http:\/\/localhost:5173\/#\/incidents\/4/);
  assert.match(text, /⚙️ Open the run in n8n: https:\/\/team\.app\.n8n\.cloud\/workflow\/AbC123\/executions\/45/);
  assert.match(text, /^━+\n#problem4 · Reliability Monitor$/m);
  // Localhost dashboard link stays as text; only the public n8n link becomes a button.
  assert.deepEqual(alertButtons(ctx).map((b) => b.text), ['⚙️ Open in n8n']);

  const bodies: Array<Record<string, unknown>> = [];
  const tg = new TelegramService(
    { botToken: '123456:TEST_TOKEN_aaaaaaaaaaaaaaaaaaaa', defaultChatId: '1', apiBaseUrl: 'https://telegram.test', timeoutMs: 500 },
    logger,
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return body.reply_markup
        ? new Response(JSON.stringify({ ok: false, description: 'Bad Request: wrong HTTP URL' }), { status: 400 })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
  );
  const result = await tg.sendMessage('1', 'hello', [{ text: 'Open', url: 'https://example.com' }]);
  assert.equal(result.ok, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].reply_markup, undefined);
});

test('owner setup code: a fresh public instance cannot be claimed without OWNER_SETUP_CODE', async () => {
  const t = await start({ enabled: true, allowSignup: false, ownerSetupCode: 'test-setup-code-123' });
  try {
    const status = JSON.parse((await t.call('GET', '/api/auth/status')).text);
    assert.equal(status.setupCodeRequired, true);
    const owner = { name: 'Sam', email: 'sam@example.com', password: PASSWORD };
    assert.equal((await t.call('POST', '/api/auth/signup', owner)).status, 403);
    const wrong = await t.call('POST', '/api/auth/signup', { ...owner, setupCode: 'nope' });
    assert.equal(wrong.status, 403);
    assert.match(wrong.text, /SETUP_CODE_INVALID/);
    const ok = await t.call('POST', '/api/auth/signup', { ...owner, setupCode: 'test-setup-code-123' });
    assert.equal(ok.status, 201);
    // Once the owner exists, the code is irrelevant and sign-up stays closed.
    const after = JSON.parse((await t.call('GET', '/api/auth/status')).text);
    assert.equal(after.setupCodeRequired, false);
    assert.equal(after.signupOpen, false);
    const second = await t.call('POST', '/api/auth/signup', { name: 'Eve', email: 'eve@example.com', password: PASSWORD, setupCode: 'test-setup-code-123' });
    assert.equal(second.status, 403);
    assert.match(second.text, /SIGNUP_CLOSED/);
  } finally {
    await t.close();
  }
});

test('open sign-up: anyone can create an account and view, only the owner can change settings or close problems', async () => {
  const t = await start({ enabled: true, allowSignup: true });
  try {
    const owner = await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: PASSWORD });
    assert.equal(owner.status, 201);
    const visitor = await t.call('POST', '/api/auth/signup', { name: 'Guest', email: 'guest@example.com', password: PASSWORD });
    assert.equal(visitor.status, 201);
    const asOwner = { Cookie: cookieOf(owner.cookie) };
    const asGuest = { Cookie: cookieOf(visitor.cookie) };

    // Everyone signed in can view.
    assert.equal((await t.call('GET', '/api/workflows', undefined, asGuest)).status, 200);
    assert.equal((await t.call('GET', '/api/incidents', undefined, asGuest)).status, 200);
    assert.equal((await t.call('GET', '/api/setup/status', undefined, asGuest)).status, 200);
    assert.equal(JSON.parse((await t.call('GET', '/api/auth/status', undefined, asGuest)).text).isOwner, false);
    assert.equal(JSON.parse((await t.call('GET', '/api/auth/status', undefined, asOwner)).text).isOwner, true);

    // A visitor cannot change keys, send test messages or close problems.
    for (const [method, path] of [
      ['PUT', '/api/setup/keys/telegram'],
      ['DELETE', '/api/setup/keys/telegram'],
      ['POST', '/api/setup/test-telegram'],
      ['POST', '/api/incidents/1/resolve'],
      ['POST', '/api/incidents/1/acknowledge'],
    ] as const) {
      const res = await t.call(method, path, method === 'DELETE' ? undefined : {}, asGuest);
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.match(res.text, /OWNER_ONLY/);
    }
    assert.equal(t.telegram.length, 0);

    // The owner still can (the test message reaches Telegram).
    assert.equal((await t.call('POST', '/api/setup/test-telegram', {}, asOwner)).status, 200);
    assert.equal(t.telegram.length, 1);

    // A visitor can still sign out and manage their own agent tokens.
    assert.notEqual((await t.call('POST', '/api/agent/tokens', { label: 'mine' }, asGuest)).status, 403);
    // A visitor can delete their own account (with the password); the owner cannot.
    assert.equal((await t.call('DELETE', '/api/auth/account', { password: 'wrong password!' }, asGuest)).status, 403);
    assert.equal((await t.call('DELETE', '/api/auth/account', { password: PASSWORD }, asOwner)).status, 403);
    const gone = await t.call('DELETE', '/api/auth/account', { password: PASSWORD }, asGuest);
    assert.equal(gone.status, 200);
    assert.equal((await t.call('GET', '/api/workflows', undefined, asGuest)).status, 401);
    assert.equal((await t.call('POST', '/api/auth/login', { email: 'guest@example.com', password: PASSWORD })).status, 401);
    assert.equal(JSON.parse((await t.call('GET', '/api/auth/status', undefined, asOwner)).text).isOwner, true);
  } finally {
    await t.close();
  }
});

test('demo buttons: sample error opens one problem with one alert, fix closes it with a FIXED message (n8n and Zapier)', async () => {
  const t = await start({ enabled: true, allowSignup: true });
  try {
    const owner = await t.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: PASSWORD });
    const guest = await t.call('POST', '/api/auth/signup', { name: 'Guest', email: 'guest@example.com', password: PASSWORD });
    const asOwner = { Cookie: cookieOf(owner.cookie) };
    // Any signed-in account can run the demo; signed-out visitors cannot.
    assert.equal((await t.call('POST', '/api/demo/zapier/break', {})).status, 401);
    const asGuest = { Cookie: cookieOf(guest.cookie) };
    assert.equal((await t.call('POST', '/api/demo/zapier/break', {}, asGuest)).status, 200);
    assert.equal((await t.call('POST', '/api/demo/zapier/fix', {}, asGuest)).status, 200);
    assert.equal((await t.call('POST', '/api/demo/other/break', {}, asOwner)).status, 404);

    for (const platform of ['zapier', 'n8n'] as const) {
      const before = t.telegram.length;
      // n8n Cloud is not reachable in tests, so n8n falls back to recording the runs here.
      const broke = await t.call('POST', `/api/demo/${platform}/break`, {}, asOwner);
      assert.equal(broke.status, 200, broke.text);
      const { via, incidentId } = JSON.parse(broke.text);
      assert.equal(via, 'built-in');
      assert.ok(incidentId);
      assert.equal(t.telegram.length, before + 1, 'exactly one alert for three failures');
      const alert = String(t.telegram.at(-1)?.text);
      assert.match(alert, /Sample - /);
      assert.doesNotMatch(alert, /sk_sample|@example\.com/);

      const details = await t.call('GET', `/api/incidents/${incidentId}`, undefined, asOwner);
      assert.doesNotMatch(details.text, /sk_sample|billing\.lead|sales\.head/);
      assert.match(details.text, /REDACTED/);

      const fixed = await t.call('POST', `/api/demo/${platform}/fix`, {}, asOwner);
      assert.deepEqual(JSON.parse(fixed.text).resolvedIncidentIds, [incidentId]);
      assert.equal(t.telegram.length, before + 2);
      assert.match(String(t.telegram.at(-1)?.text), /FIXED/);
      assert.equal(JSON.parse((await t.call('GET', `/api/incidents/${incidentId}`, undefined, asOwner)).text).incident.status, 'RESOLVED');
    }

    // Clicking "fix" with nothing broken is harmless, and a second round opens a new problem.
    assert.equal((await t.call('POST', '/api/demo/zapier/fix', {}, asOwner)).status, 200);
    const again = JSON.parse((await t.call('POST', '/api/demo/zapier/break', {}, asOwner)).text);
    assert.ok(again.incidentId);
  } finally {
    await t.close();
  }
});

test('OWNER_RESET_PASSWORD: a restart sets the owner password, signs the owner out, and leaves others alone', async () => {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const boot = async (ownerResetPassword: string | null) => {
    const runtime = await createBackendRuntime({
      db,
      logger,
      aiConfig: { provider: 'disabled', model: null, endpoint: null, apiKey: null, timeoutMs: 100 },
      keyFilePath: null,
      auth: { enabled: true, allowSignup: true, ownerResetPassword },
    });
    const server = await new Promise<http.Server>((resolve) => {
      const s = runtime.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, cookie: res.headers.get('set-cookie') };
    };
    return { call, close: () => new Promise<void>((r) => server.close(() => r())) };
  };

  const first = await boot(null);
  const owner = await first.call('POST', '/api/auth/signup', { name: 'Sam', email: 'sam@example.com', password: PASSWORD });
  await first.call('POST', '/api/auth/signup', { name: 'Guest', email: 'guest@example.com', password: PASSWORD });
  await first.close();

  const NEW = 'reset-password-for-test';
  const second = await boot(NEW);
  try {
    assert.equal((await second.call('GET', '/api/workflows', undefined, { Cookie: cookieOf(owner.cookie) })).status, 401);
    assert.equal((await second.call('POST', '/api/auth/login', { email: 'sam@example.com', password: PASSWORD })).status, 401);
    assert.equal((await second.call('POST', '/api/auth/login', { email: 'sam@example.com', password: NEW })).status, 200);
    assert.equal((await second.call('POST', '/api/auth/login', { email: 'guest@example.com', password: PASSWORD })).status, 200);
  } finally {
    await second.close();
  }
  // Restarting again with the same setting changes nothing and keeps the owner signed in.
  const third = await boot(NEW);
  try {
    const login = await third.call('POST', '/api/auth/login', { email: 'sam@example.com', password: NEW });
    await third.close();
    const fourth = await boot(NEW);
    assert.equal((await fourth.call('GET', '/api/workflows', undefined, { Cookie: cookieOf(login.cookie) })).status, 200);
    await fourth.close();
  } catch (error) {
    await third.close().catch(() => undefined);
    throw error;
  }
});
