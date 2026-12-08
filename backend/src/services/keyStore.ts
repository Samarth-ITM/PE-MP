import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Db } from '../db/db.js';

/** Settings a person may supply from the dashboard instead of backend/.env. */
export const STORED_KEY_NAMES = [
  'GEMINI_API_KEY',
  'AI_MODEL',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_DEFAULT_CHAT_ID',
] as const;
export type StoredKeyName = (typeof STORED_KEY_NAMES)[number];

export type KeySource = 'dashboard' | 'env' | 'none';

const FORMAT = 'v1';

/**
 * Stores dashboard-supplied keys encrypted with AES-256-GCM.
 * The encryption key lives in a separate file next to the database (mode 0600), so a copy
 * of the database alone does not reveal the keys. Values are write-only: nothing here
 * returns a stored value to the API layer, only to the services that use it.
 */
export class KeyStore {
  private readonly db: Db;
  private readonly key: Buffer;

  constructor(db: Db, options: { keyFilePath?: string | null; encryptionSecret?: string | null } = {}) {
    this.db = db;
    if (options.encryptionSecret) {
      // Hosted: the key comes from a secret environment variable (any long random string).
      this.key = createHash('sha256').update(options.encryptionSecret, 'utf8').digest();
    } else {
      this.key = options.keyFilePath ? loadOrCreateKeyFile(options.keyFilePath) : randomBytes(32);
    }
  }

  public async get(name: StoredKeyName): Promise<string | null> {
    const row = (await this.db.get('SELECT value_encrypted FROM app_settings WHERE name = ?', [name])) as { value_encrypted: string } | undefined;
    if (!row) return null;
    try {
      return this.decrypt(row.value_encrypted);
    } catch {
      // Key file replaced or value corrupted: treat as not set rather than crash.
      return null;
    }
  }

  public async has(name: StoredKeyName): Promise<boolean> {
    return await this.get(name) !== null;
  }

  public async set(name: StoredKeyName, value: string): Promise<void> {
    (await this.db.run(`INSERT INTO app_settings (name, value_encrypted, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(name) DO UPDATE SET value_encrypted = excluded.value_encrypted, updated_at = excluded.updated_at`, [name, this.encrypt(value)]));
  }

  public async remove(name: StoredKeyName): Promise<void> {
    (await this.db.run('DELETE FROM app_settings WHERE name = ?', [name]));
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [FORMAT, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
  }

  private decrypt(stored: string): string {
    const [format, iv, tag, data] = stored.split(':');
    if (format !== FORMAT || !iv || !tag || data === undefined) throw new Error('Unknown format');
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}

function loadOrCreateKeyFile(path: string): Buffer {
  if (existsSync(path)) {
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'base64');
    if (key.length === 32) return key;
    throw new Error(`Key file ${path} is not a valid 32-byte key.`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(path, key.toString('base64'), { mode: 0o600 });
  chmodSync(path, 0o600);
  return key;
}
