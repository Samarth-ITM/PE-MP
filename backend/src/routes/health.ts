import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../db/db.js';
import { checkDatabaseHealth } from '../db/connection.js';
import { BadRequestError, ServiceUnavailableError } from '../errors/httpErrors.js';

/**
 * Creates the health check router verifying Express and SQLite connectivity.
 */
export function createHealthRouter(db: Db): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    const { details } = req.query;
    if (details !== undefined && details !== 'true' && details !== 'false') {
      next(new BadRequestError('Query parameter "details" must be "true" or "false".'));
      return;
    }

    try {
      const dbHealth = await checkDatabaseHealth(db);
      const body: Record<string, unknown> = {
        status: 'ok',
        database: {
          connected: dbHealth.connected,
        },
        timestamp: new Date().toISOString(),
      };

      if (details === 'true') {
        body.database = dbHealth;
      }

      res.status(200).json(body);
    } catch {
      next(new ServiceUnavailableError('Database connectivity check failed.'));
    }
  });

  return router;
}
