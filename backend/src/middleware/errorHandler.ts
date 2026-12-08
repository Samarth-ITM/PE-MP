import type { NextFunction, Request, Response } from 'express';
import { HttpError, NotFoundError } from '../errors/httpErrors.js';
import type { Logger } from '../utils/logger.js';

interface JsonSyntaxError extends SyntaxError {
  status?: number;
  type?: string;
}

function isMalformedJsonError(err: unknown): err is JsonSyntaxError {
  return (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as JsonSyntaxError).status === 400
  );
}

/**
 * Handles unmatched routes with a consistent 404 JSON payload.
 */
export function notFoundHandler(_req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError('Route not found'));
}

/**
 * Centralized Express error handler that returns safe error responses without leaking internals.
 */
export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (isMalformedJsonError(err)) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      });
      return;
    }

    if (err instanceof HttpError) {
      if (err.statusCode >= 500) {
        logger.error('Request failed with server error', {
          method: req.method,
          path: req.path,
          code: err.code,
        });
      }
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    logger.error('Unhandled request error', {
      method: req.method,
      path: req.path,
      errorName: err instanceof Error ? err.name : 'UnknownError',
    });

    res.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      },
    });
  };
}
