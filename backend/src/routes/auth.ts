import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../errors/httpErrors.js';
import type { AuthService, UserRecord } from '../services/authService.js';

export const SESSION_COOKIE = 'wrm_session';
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const MIN_PASSWORD = 10;

export interface AuthOptions {
  service: AuthService;
  /** Allow more accounts after the first. Off by default: the first account owns the monitor. */
  allowSignup: boolean;
  /**
   * When set, creating the very first (owner) account requires this code. Stops a stranger
   * from claiming a freshly deployed public instance before its owner does.
   */
  ownerSetupCode?: string | null;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: UserRecord;
    viaAgentToken?: boolean;
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function sessionCookie(req: Request, value: string, maxAgeSeconds: number): string {
  const secure = req.secure ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/** Simple in-memory brake on password guessing: 8 failed tries per email+IP per 15 minutes. */
class LoginLimiter {
  private readonly failures = new Map<string, number[]>();
  private key(req: Request, email: string): string {
    return `${req.ip ?? 'unknown'}|${email.toLowerCase()}`;
  }
  public blocked(req: Request, email: string, now = Date.now()): boolean {
    const recent = (this.failures.get(this.key(req, email)) ?? []).filter((t) => now - t < 15 * 60_000);
    this.failures.set(this.key(req, email), recent);
    return recent.length >= 8;
  }
  public fail(req: Request, email: string, now = Date.now()): void {
    const k = this.key(req, email);
    this.failures.set(k, [...(this.failures.get(k) ?? []), now]);
  }
  public clear(req: Request, email: string): void {
    this.failures.delete(this.key(req, email));
  }
}

function field(body: unknown, name: string): string {
  const value = (body as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : '';
}

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export function createAuthRouter({ service, allowSignup, ownerSetupCode }: AuthOptions): Router {
  const router = Router();
  const limiter = new LoginLimiter();

  router.get('/status', async (req: Request, res: Response) => {
    const user = await service.userForSession(readCookie(req, SESSION_COOKIE));
    const users = await service.userCount();
    res.json({
      user,
      needsFirstAccount: users === 0,
      signupOpen: users === 0 || allowSignup,
      isOwner: Boolean(user && user.id === (await service.ownerId())),
      setupCodeRequired: users === 0 && Boolean(ownerSetupCode),
    });
  });

  router.post('/signup', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const name = field(req.body, 'name').trim();
      const email = field(req.body, 'email').trim();
      const password = field(req.body, 'password');
      const firstAccount = (await service.userCount()) === 0;
      if (!(firstAccount || allowSignup)) {
        throw new HttpError(403, 'SIGNUP_CLOSED', 'New accounts are turned off. Ask the owner of this monitor to sign you in.');
      }
      if (firstAccount && ownerSetupCode) {
        const code = field(req.body, 'setupCode').trim();
        if (limiter.blocked(req, 'setup-code')) {
          throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong setup codes. Wait 15 minutes and try again.');
        }
        if (!code || !sameSecret(code, ownerSetupCode)) {
          limiter.fail(req, 'setup-code');
          throw new HttpError(403, 'SETUP_CODE_INVALID', 'That setup code is not right. Find OWNER_SETUP_CODE in your hosting settings.');
        }
      }
      if (name.length < 1 || name.length > 60) throw new HttpError(400, 'BAD_REQUEST', 'Enter your name (up to 60 characters).');
      if (!EMAIL.test(email)) throw new HttpError(400, 'BAD_REQUEST', 'Enter a valid email address.');
      if (password.length < MIN_PASSWORD || password.length > 200) {
        throw new HttpError(400, 'BAD_REQUEST', `Use a password of at least ${MIN_PASSWORD} characters.`);
      }
      if (await service.emailExists(email)) throw new HttpError(409, 'CONFLICT', 'An account with this email already exists. Sign in instead.');
      const user = await service.createUser(email, name, password);
      const session = await service.createSession(user.id);
      res.setHeader('Set-Cookie', sessionCookie(req, session.token, session.maxAgeSeconds));
      res.status(201).json({ user });
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const email = field(req.body, 'email').trim();
      const password = field(req.body, 'password');
      if (!email || !password) throw new HttpError(400, 'BAD_REQUEST', 'Enter your email and password.');
      if (limiter.blocked(req, email)) {
        throw new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong passwords. Wait 15 minutes and try again.');
      }
      const user = await service.checkCredentials(email, password);
      if (!user) {
        limiter.fail(req, email);
        throw new HttpError(401, 'UNAUTHORIZED', 'Email or password is incorrect.');
      }
      limiter.clear(req, email);
      const session = await service.createSession(user.id);
      res.setHeader('Set-Cookie', sessionCookie(req, session.token, session.maxAgeSeconds));
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  // Anyone except the owner can delete their own account (password required).
  router.delete('/account', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await service.userForSession(readCookie(req, SESSION_COOKIE));
      if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Sign in to delete your account.');
      if (user.id === (await service.ownerId())) {
        throw new HttpError(403, 'OWNER_ONLY', 'The owner account cannot be deleted here.');
      }
      if (!(await service.checkCredentials(user.email, field(req.body, 'password')))) {
        throw new HttpError(403, 'WRONG_PASSWORD', 'That password is not right.');
      }
      await service.deleteUser(user.id);
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', async (req: Request, res: Response) => {
    await service.deleteSession(readCookie(req, SESSION_COOKIE));
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
    res.json({ ok: true });
  });

  return router;
}

/**
 * Anyone with an account can view everything. Changes (saved keys, test messages,
 * acknowledging or closing problems) are kept for the owner, the first account.
 * Each user's own agent tokens under /api/agent stay theirs to manage, and the sample-error
 * demo buttons under /api/demo work for every signed-in account.
 */
export function requireOwnerForChanges(service: AuthService) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (req.method === 'GET' || req.method === 'HEAD' || req.path.startsWith('/agent/') || req.path.startsWith('/auth/') || req.path.startsWith('/demo/')) return next();
      if (req.user && req.user.id === (await service.ownerId())) return next();
      next(new HttpError(403, 'OWNER_ONLY', 'Only the owner of this monitor can change settings or close problems. You can still view everything.'));
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Protects /api: a signed-in browser session is required. A read-only agent token
 * (Authorization: Bearer wrm_agent_...) is accepted only for GET /api/agent/*.
 */
export function requireLogin(service: AuthService) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const user = await service.userForSession(readCookie(req, SESSION_COOKIE));
    if (user) {
      req.user = user;
      return next();
    }
    const bearer = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (bearer && req.method === 'GET' && req.path.startsWith('/agent/')) {
      const agentUser = await service.userForAgentToken(bearer);
      if (agentUser) {
        req.user = agentUser;
        req.viaAgentToken = true;
        return next();
      }
    }
    next(new HttpError(401, 'UNAUTHORIZED', 'Sign in to use the monitor.'));
  };
}
