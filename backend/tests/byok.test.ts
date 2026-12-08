import { listTables, openTestDatabase } from './testDb.js';
import assert from 'node:assert/strict';
import type http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBackendRuntime } from '../src/app.js';
import { runMigrations } from '../src/db/migrations.js';
import type { FetchLike } from '../src/services/aiSummaryService.js';
import { KeyStore } from '../src/services/keyStore.js';
import type { Logger } from '../src/utils/logger.js';

const logs: string[] = [];
const logger: Logger = {
  debug: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  info: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  warn: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
  error: (m: string, meta?: unknown) => logs.push(m + JSON.stringify(meta ?? {})),
} as unknown as Logger;

const ENV_GEMINI = 'ENVKEY_gemini_aaaaaaaaaaaaaaaaaaaa';
const NEW_GEMINI = 'NEWKEY_gemini_bbbbbbbbbbbbbbbbbbbbbbbb';
const ENV_BOT = '111111:ENVTOKEN_aaaaaaaaaaaaaaaaaaaaaaaa';
const NEW_BOT = '222222:NEWTOKEN_bbbbbbbbbbbbbbbbbbbbbbbb';

interface Seen { url: string; headers: Record<string, string>; body: string }

async function start(opts: { keyFilePath?: string | null; envGemini?: boolean } = {}) {
  const db = await openTestDatabase(':memory:');
  await runMigrations(db);
  const seen: Seen[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = String(init?.body ?? '');
    seen.push({ url, headers, body });
    const json = (o: unknown, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('gemini.test')) {
      const key = headers['x-goog-api-key'];
      if (url.endsWith('/models/missing-model')) return json({}, 404);
      if (key === 'BADKEY_gemini_cccccccccccccccccccccc') return json({}, 403);
      if (url.includes(':generateContent')) {
        return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ whatHappened: 'The service was unavailable.', impact: 'Runs did not finish.', nextSteps: ['Check the service.'], uncertainty: null }) }] } }] });
      }
      return json({ name: 'models/x' });
    }
    if (url.includes('telegram.test')) {
      if (url.includes('BADTOKEN')) return json({ ok: false, description: 'Unauthorized' }, 401);
      if (url.endsWith('/getMe')) return json({ ok: true, result: { username: 'monitor_bot' } });
      if (url.endsWith('/getChat')) return json(JSON.parse(body).chat_id === '999' ? { ok: false, description: 'chat not found' } : { ok: true, result: {} });
      return json({ ok: true, result: { message_id: 1 } });
    }
    throw new Error('unexpected ' + url);
  };
  const runtime = await createBackendRuntime({
    db,
    logger,
    keyFilePath: opts.keyFilePath,
    aiConfig: {
      provider: opts.envGemini === false ? 'disabled' : 'gemini',
      model: opts.envGemini === false ? null : 'gemini-env-model',
      endpoint: 'https://gemini.test/v1beta',
      apiKey: opts.envGemini === false ? null : ENV_GEMINI,
      timeoutMs: 2000,
    },
    telegramConfig: { botToken: ENV_BOT, defaultChatId: '12345', apiBaseUrl: 'https://telegram.test', timeoutMs: 2000 },
    fetchImpl,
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
    return { status: res.status, text: await res.text() };
  };
  return { db, seen, call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('BYOK: Gemini key saved from the dashboard is verified, encrypted, used, and never returned', async () => {
  const t = await start();
  try {
    let status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.ai.keySource, 'env');
    assert.equal(status.keysEditable, true);
    // No hosting configured (local): the setup page shows backend/.env instructions.
    assert.deepEqual(status.hosting, { hosted: false, settingsPlace: null, webhookBaseUrl: null });

    // Bad format is refused before any network call.
    assert.equal((await t.call('PUT', '/api/setup/keys/gemini', { apiKey: 'short' })).status, 400);
    // Provider rejects the key: nothing is saved.
    const bad = JSON.parse((await t.call('PUT', '/api/setup/keys/gemini', { apiKey: 'BADKEY_gemini_cccccccccccccccccccccc' })).text);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /rejected this API key/);
    // Unknown model.
    await new Promise((r) => setTimeout(r, 3100));
    const missing = JSON.parse((await t.call('PUT', '/api/setup/keys/gemini', { apiKey: NEW_GEMINI, model: 'missing-model' })).text);
    assert.equal(missing.ok, false);
    assert.match(missing.message, /model "missing-model" was not found/);
    assert.equal(((await t.db.get('SELECT COUNT(*) AS c FROM app_settings')) as { c: number }).c, 0);

    await new Promise((r) => setTimeout(r, 3100));
    const saved = await t.call('PUT', '/api/setup/keys/gemini', { apiKey: NEW_GEMINI, model: 'gemini-2.5-flash' });
    assert.equal(saved.status, 200);
    assert.equal(JSON.parse(saved.text).ok, true);
    assert.ok(!saved.text.includes(NEW_GEMINI));

    status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.ai.keySource, 'dashboard');
    assert.equal(status.ai.model, 'gemini-2.5-flash');
    const statusText = JSON.stringify(status);
    assert.ok(!statusText.includes(NEW_GEMINI) && !statusText.includes(ENV_GEMINI));

    // Stored encrypted, not in plain text.
    const rows = (await t.db.all('SELECT value_encrypted FROM app_settings')) as Array<{ value_encrypted: string }>;
    assert.ok(rows.every((r) => r.value_encrypted.startsWith('v1:') && !r.value_encrypted.includes(NEW_GEMINI)));

    // The AI service now uses the new key and model immediately.
    t.seen.length = 0;
    const test2 = JSON.parse((await t.call('POST', '/api/setup/test-ai')).text);
    assert.equal(test2.ok, true);
    const gen = t.seen.find((s) => s.url.includes(':generateContent'));
    assert.ok(gen);
    assert.equal(gen.headers['x-goog-api-key'], NEW_GEMINI);
    assert.match(gen.url, /models\/gemini-2\.5-flash:generateContent/);

    // Removing returns to backend/.env.
    assert.equal((await t.call('DELETE', '/api/setup/keys/gemini')).status, 200);
    status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.ai.keySource, 'env');
    assert.equal(status.ai.model, 'gemini-env-model');

    assert.ok(!logs.join('\n').includes(NEW_GEMINI), 'keys never logged');
  } finally {
    await t.close();
  }
});

test('BYOK: Gemini can be turned on from the dashboard when .env has no AI settings', async () => {
  const t = await start({ envGemini: false });
  try {
    let status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.ai.configured, false);
    assert.equal(status.ai.keySource, 'none');
    const saved = JSON.parse((await t.call('PUT', '/api/setup/keys/gemini', { apiKey: NEW_GEMINI })).text);
    assert.equal(saved.ok, true);
    status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.ai.configured, true);
    assert.equal(status.ai.provider, 'gemini');
    assert.equal(status.ai.model, 'gemini-2.5-flash');
  } finally {
    await t.close();
  }
});

test('BYOK: Telegram token and chat are verified with getMe/getChat before saving and then used', async () => {
  const t = await start();
  try {
    assert.equal((await t.call('PUT', '/api/setup/keys/telegram', { botToken: 'nope' })).status, 400);
    assert.equal((await t.call('PUT', '/api/setup/keys/telegram', { chatId: 'abc' })).status, 400);
    assert.equal((await t.call('PUT', '/api/setup/keys/telegram', {})).status, 400);

    const wrongChat = JSON.parse((await t.call('PUT', '/api/setup/keys/telegram', { botToken: NEW_BOT, chatId: '999' })).text);
    assert.equal(wrongChat.ok, false);
    assert.match(wrongChat.message, /cannot see that chat/);
    assert.equal(((await t.db.get('SELECT COUNT(*) AS c FROM app_settings')) as { c: number }).c, 0);

    await new Promise((r) => setTimeout(r, 3100));
    const saved = await t.call('PUT', '/api/setup/keys/telegram', { botToken: NEW_BOT, chatId: '-1001234567890' });
    assert.equal(JSON.parse(saved.text).ok, true);
    assert.match(JSON.parse(saved.text).message, /@monitor_bot/);
    assert.ok(!saved.text.includes(NEW_BOT));

    const status = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(status.telegram.tokenSource, 'dashboard');
    assert.equal(status.telegram.chatSource, 'dashboard');
    assert.ok(!JSON.stringify(status).includes('-1001234567890'));

    t.seen.length = 0;
    const sent = JSON.parse((await t.call('POST', '/api/setup/test-telegram')).text);
    assert.equal(sent.ok, true);
    const send = t.seen.find((s) => s.url.endsWith('/sendMessage'));
    assert.ok(send);
    assert.ok(send.url.includes(`/bot${NEW_BOT}/`));
    assert.equal(JSON.parse(send.body).chat_id, '-1001234567890');

    await t.call('DELETE', '/api/setup/keys/telegram');
    const after = JSON.parse((await t.call('GET', '/api/setup/status')).text);
    assert.equal(after.telegram.tokenSource, 'env');
    assert.equal((await t.call('DELETE', '/api/setup/keys/other')).status, 404);
  } finally {
    await t.close();
  }
});

test('changes from other websites are refused; the dashboard and scripts are allowed', async () => {
  const t = await start();
  try {
    const evil = await t.call('PUT', '/api/setup/keys/telegram', { chatId: '1' }, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    const evilResolve = await t.call('POST', '/api/incidents/1/resolve', {}, { Origin: 'https://evil.example' });
    assert.equal(evilResolve.status, 403);
    const dash = await t.call('POST', '/api/incidents/1/resolve', {}, { Origin: 'http://localhost:5173' });
    assert.equal(dash.status, 404, 'allowed through the guard; incident simply does not exist');
    const reads = await t.call('GET', '/api/workflows', undefined, { Origin: 'https://evil.example' });
    assert.equal(reads.status, 200);
  } finally {
    await t.close();
  }
});

test('KeyStore persists across restarts with its key file, and fails closed with a different key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keystore-'));
  try {
    const keyFile = join(dir, '.monitor-key');
    const dbPath = join(dir, 'm.db');
    const db1 = await openTestDatabase(dbPath);
    await runMigrations(db1);
    await new KeyStore(db1, { keyFilePath: keyFile }).set('TELEGRAM_BOT_TOKEN', NEW_BOT);
    const stored = await db1.get<{ value_encrypted: string }>('SELECT value_encrypted FROM app_settings WHERE name = ?', ['TELEGRAM_BOT_TOKEN']);
    assert.ok(stored && !stored.value_encrypted.includes(NEW_BOT), 'stored value must be encrypted');
    db1.close();
    assert.equal((statSync(keyFile).mode & 0o777).toString(8), '600');
    if (db1.dialect === 'sqlite') {
      assert.ok(!readFileSync(dbPath).toString('latin1').includes(NEW_BOT));
    }

    const db2 = await openTestDatabase(dbPath);
    assert.equal(await new KeyStore(db2, { keyFilePath: keyFile }).get('TELEGRAM_BOT_TOKEN'), NEW_BOT);
    writeFileSync(keyFile, Buffer.alloc(32, 7).toString('base64'));
    assert.equal(await new KeyStore(db2, { keyFilePath: keyFile }).get('TELEGRAM_BOT_TOKEN'), null);
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('KeyStore with SETTINGS_ENCRYPTION_KEY (hosted mode) survives restarts and fails closed with another secret', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keystore-hosted-'));
  try {
    const dbPath = join(dir, 'hosted.db');
    const secret = 'test-only-hosted-secret-' + 'x'.repeat(24);
    const db1 = await openTestDatabase(dbPath);
    await runMigrations(db1);
    await new KeyStore(db1, { encryptionSecret: secret }).set('TELEGRAM_BOT_TOKEN', NEW_BOT);
    db1.close();

    // A "restart": new connection, no key file anywhere, same secret from the environment.
    const db2 = await openTestDatabase(dbPath);
    assert.equal(await new KeyStore(db2, { encryptionSecret: secret }).get('TELEGRAM_BOT_TOKEN'), NEW_BOT);
    assert.equal(await new KeyStore(db2, { encryptionSecret: secret + '-other' }).get('TELEGRAM_BOT_TOKEN'), null);
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
