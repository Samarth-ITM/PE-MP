import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ServiceUnavailableError, UnauthorizedError } from '../errors/httpErrors.js';
import type { Logger } from '../utils/logger.js';

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function extractProvidedSecret(req: Request): string | null {
  const headerSecret = req.get('x-webhook-secret')?.trim();
  if (headerSecret) {
    return headerSecret;
  }

  const authHeader = req.get('authorization')?.trim();
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    return token.length > 0 ? token : null;
  }

  return null;
}

/**
 * Verifies incoming webhook requests against a configured shared secret using constant-time comparison.
 */
export function createWebhookAuthMiddleware(
  expectedSecret: string | null | undefined,
  providerName: string,
  logger: Logger
): RequestHandler {
  const normalizedExpected = expectedSecret?.trim() || null;

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!normalizedExpected) {
      logger.error('Webhook authentication secret is not configured', {
        provider: providerName,
      });
      next(new ServiceUnavailableError(`${providerName} webhook authentication is not configured.`));
      return;
    }

    const provided = extractProvidedSecret(req);
    if (!provided) {
      logger.warn('Webhook request rejected due to missing credentials', {
        provider: providerName,
        path: req.path,
      });
      next(new UnauthorizedError('Invalid or missing webhook credentials.'));
      return;
    }

    const matches = crypto.timingSafeEqual(sha256(provided), sha256(normalizedExpected));
    if (!matches) {
      logger.warn('Webhook request rejected due to invalid credentials', {
        provider: providerName,
        path: req.path,
      });
      next(new UnauthorizedError('Invalid or missing webhook credentials.'));
      return;
    }

    next();
  };
}
