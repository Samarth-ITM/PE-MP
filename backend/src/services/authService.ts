import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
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
  constructor(private readonly db: DatabaseSync) {}

  public userCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  public async createUser(email: string, name: string, password: string): Promise<UserRecord> {
    const hash = await hashPassword(password);
    const res = this.db
      .prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
      .run(email.trim().toLowerCase(), name.trim(), hash);
    return this.getUser(Number(res.lastInsertRowid)) as UserRecord;
  }

  public emailExists(email: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.trim().toLowerCase()));
  }

  public getUser(id: number): UserRecord | null {
    const row = this.db.prepare('SELECT id, email, name, created_at FROM users WHERE id = ?').get(id) as
      | { id: number; email: string; name: string; created_at: string }
      | undefined;
    return row ? { id: row.id, email: row.email, name: row.name, createdAt: row.created_at } : null;
  }

  /** Returns the user when the email and password match; null otherwise (same timing either way). */
  public async checkCredentials(email: string, password: string): Promise<UserRecord | null> {
    const row = this.db
      .prepare('SELECT id, password_hash FROM users WHERE email = ?')
      .get(email.trim().toLowerCase()) as { id: number; password_hash: string } | undefined;
    if (!row) {
      dummyHash ??= hashPassword(randomBytes(12).toString('hex'));
      await verifyPassword(password, await dummyHash);
      return null;
    }
    return (await verifyPassword(password, row.password_hash)) ? this.getUser(row.id) : null;
  }

  public createSession(userId: number, now: Date = new Date()): { token: string; maxAgeSeconds: number } {
    const token = randomBytes(32).toString('base64url');
    const maxAgeSeconds = SESSION_DAYS * 24 * 3600;
    const expires = new Date(now.getTime() + maxAgeSeconds * 1000).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, expires);
    // Housekeeping: drop expired sessions.
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
    return { token, maxAgeSeconds };
  }

  public userForSession(token: string | undefined, now: Date = new Date()): UserRecord | null {
    if (!token || token.length > 200) return null;
    const row = this.db.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?').get(sha256(token)) as
      | { user_id: number; expires_at: string }
      | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= now.getTime()) {
      this.deleteSession(token);
      return null;
    }
    return this.getUser(row.user_id);
  }

  public deleteSession(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  public createAgentToken(userId: number, label: string): { token: string; record: AgentTokenRecord } {
    const token = `${AGENT_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
    const res = this.db
      .prepare('INSERT INTO agent_tokens (user_id, label, token_hash, token_hint) VALUES (?, ?, ?, ?)')
      .run(userId, label.trim() || 'AI agent', sha256(token), token.slice(-4));
    const record = this.listAgentTokens(userId).find((t) => t.id === Number(res.lastInsertRowid)) as AgentTokenRecord;
    return { token, record };
  }

  public listAgentTokens(userId: number): AgentTokenRecord[] {
    const rows = this.db
      .prepare('SELECT id, label, token_hint, last_used_at, created_at FROM agent_tokens WHERE user_id = ? ORDER BY id DESC')
      .all(userId) as Array<{ id: number; label: string; token_hint: string; last_used_at: string | null; created_at: string }>;
    return rows.map((r) => ({ id: r.id, label: r.label, hint: r.token_hint, lastUsedAt: r.last_used_at, createdAt: r.created_at }));
  }

  public revokeAgentToken(userId: number, id: number): boolean {
    return this.db.prepare('DELETE FROM agent_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes === 1;
  }

  public userForAgentToken(token: string, now: Date = new Date()): UserRecord | null {
    if (!token.startsWith(AGENT_TOKEN_PREFIX) || token.length > 200) return null;
    const row = this.db.prepare('SELECT id, user_id FROM agent_tokens WHERE token_hash = ?').get(sha256(token)) as
      | { id: number; user_id: number }
      | undefined;
    if (!row) return null;
    this.db.prepare('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
    return this.getUser(row.user_id);
  }
}
