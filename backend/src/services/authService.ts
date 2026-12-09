import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { Db } from '../db/db.js';

async function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export interface UserRecord {
  id: number;
  email: string;
  name: string;
  createdAt: string;
}

export interface AgentTokenRecord {
  id: number;
  label: string;
  hint: string;
  lastUsedAt: string | null;
  createdAt: string;
}

const SESSION_DAYS = 14;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
export const AGENT_TOKEN_PREFIX = 'wrm_agent_';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A hash to compare against when the email is unknown, so timing does not reveal which emails exist. */
let dummyHash: Promise<string> | null = null;

/**
 * Accounts, browser sessions and read-only agent tokens. Secrets (passwords, session cookies,
 * agent tokens) are never stored: only scrypt or SHA-256 hashes are.
 */
export class AuthService {
  constructor(private readonly db: Db) {}

  public async userCount(): Promise<number> {
    return ((await this.db.get('SELECT COUNT(*) AS n FROM users')) as { n: number }).n;
  }

  public async createUser(email: string, name: string, password: string): Promise<UserRecord> {
    const hash = await hashPassword(password);
    const res = (await this.db.run('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)', [email.trim().toLowerCase(), name.trim(), hash]));
    return (await this.getUser(Number(res.lastInsertRowid))) as UserRecord;
  }

  /** The owner is the first account ever created (lowest id). */
  public async ownerId(): Promise<number | null> {
    const row = (await this.db.get('SELECT MIN(id) AS id FROM users')) as { id: number | null } | undefined;
    return row?.id ?? null;
  }

  /** Removes an account; its sessions and agent tokens go with it (ON DELETE CASCADE). */
  public async deleteUser(id: number): Promise<boolean> {
    await this.db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
    await this.db.run('DELETE FROM agent_tokens WHERE user_id = ?', [id]);
    return (await this.db.run('DELETE FROM users WHERE id = ?', [id])).changes === 1;
  }

  /**
   * Sets the owner's password (from OWNER_RESET_PASSWORD on the host). Does nothing when the
   * owner already uses that password, so it is safe on every restart. Returns true on a change.
   */
  public async resetOwnerPassword(password: string): Promise<boolean> {
    const ownerId = await this.ownerId();
    if (ownerId === null) return false;
    const row = (await this.db.get('SELECT password_hash FROM users WHERE id = ?', [ownerId])) as { password_hash: string } | undefined;
    if (row && (await verifyPassword(password, row.password_hash))) return false;
    await this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(password), ownerId]);
    // Sign out every existing session of the owner, so only the new password works.
    await this.db.run('DELETE FROM sessions WHERE user_id = ?', [ownerId]);
    return true;
  }

  public async emailExists(email: string): Promise<boolean> {
    return Boolean((await this.db.get('SELECT 1 FROM users WHERE email = ?', [email.trim().toLowerCase()])));
  }

  public async getUser(id: number): Promise<UserRecord | null> {
    const row = (await this.db.get('SELECT id, email, name, created_at FROM users WHERE id = ?', [id])) as
      | { id: number; email: string; name: string; created_at: string }
      | undefined;
    return row ? { id: row.id, email: row.email, name: row.name, createdAt: row.created_at } : null;
  }

  /** Returns the user when the email and password match; null otherwise (same timing either way). */
  public async checkCredentials(email: string, password: string): Promise<UserRecord | null> {
    const row = (await this.db.get('SELECT id, password_hash FROM users WHERE email = ?', [email.trim().toLowerCase()])) as { id: number; password_hash: string } | undefined;
    if (!row) {
      dummyHash ??= hashPassword(randomBytes(12).toString('hex'));
      await verifyPassword(password, await dummyHash);
      return null;
    }
    return (await verifyPassword(password, row.password_hash)) ? await this.getUser(row.id) : null;
  }

  public async createSession(userId: number, now: Date = new Date()): Promise<{ token: string; maxAgeSeconds: number }> {
    const token = randomBytes(32).toString('base64url');
    const maxAgeSeconds = SESSION_DAYS * 24 * 3600;
    const expires = new Date(now.getTime() + maxAgeSeconds * 1000).toISOString();
    (await this.db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [sha256(token), userId, expires]));
    // Housekeeping: drop expired sessions.
    (await this.db.run('DELETE FROM sessions WHERE expires_at < ?', [now.toISOString()]));
    return { token, maxAgeSeconds };
  }

  public async userForSession(token: string | undefined, now: Date = new Date()): Promise<UserRecord | null> {
    if (!token || token.length > 200) return null;
    const row = (await this.db.get('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?', [sha256(token)])) as
      | { user_id: number; expires_at: string }
      | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= now.getTime()) {
      await this.deleteSession(token);
      return null;
    }
    return this.getUser(row.user_id);
  }

  public async deleteSession(token: string | undefined): Promise<void> {
    if (token) (await this.db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]));
  }

  public async createAgentToken(userId: number, label: string): Promise<{ token: string; record: AgentTokenRecord }> {
    const token = `${AGENT_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
    const res = (await this.db.run('INSERT INTO agent_tokens (user_id, label, token_hash, token_hint) VALUES (?, ?, ?, ?)', [userId, label.trim() || 'AI agent', sha256(token), token.slice(-4)]));
    const record = (await this.listAgentTokens(userId)).find((t) => t.id === Number(res.lastInsertRowid)) as AgentTokenRecord;
    return { token, record };
  }

  public async listAgentTokens(userId: number): Promise<AgentTokenRecord[]> {
    const rows = (await this.db.all('SELECT id, label, token_hint, last_used_at, created_at FROM agent_tokens WHERE user_id = ? ORDER BY id DESC', [userId])) as Array<{ id: number; label: string; token_hint: string; last_used_at: string | null; created_at: string }>;
    return rows.map((r) => ({ id: r.id, label: r.label, hint: r.token_hint, lastUsedAt: r.last_used_at, createdAt: r.created_at }));
  }

  public async revokeAgentToken(userId: number, id: number): Promise<boolean> {
    return (await this.db.run('DELETE FROM agent_tokens WHERE id = ? AND user_id = ?', [id, userId])).changes === 1;
  }

  public async userForAgentToken(token: string, now: Date = new Date()): Promise<UserRecord | null> {
    if (!token.startsWith(AGENT_TOKEN_PREFIX) || token.length > 200) return null;
    const row = (await this.db.get('SELECT id, user_id FROM agent_tokens WHERE token_hash = ?', [sha256(token)])) as
      | { id: number; user_id: number }
      | undefined;
    if (!row) return null;
    (await this.db.run('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?', [now.toISOString(), row.id]));
    return this.getUser(row.user_id);
  }
}
