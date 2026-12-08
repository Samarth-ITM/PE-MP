import { dirname, join } from 'node:path';
import { createBackendRuntime } from './app.js';
import { loadConfig } from './config/env.js';
import { openDatabase } from './db/connection.js';
import { runMigrations } from './db/migrations.js';
import { createLogger } from './utils/logger.js';

function startServer(): void {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = openDatabase(config.databasePath);

  const appliedMigrations = runMigrations(db);
  logger.info('Database initialized', {
    appliedMigrations,
  });

  const { app, retryWorker, overdueWorker } = createBackendRuntime({
    db,
    logger,
    monitoringConfig: config.monitoring,
    n8nWebhookSecret: config.n8nWebhookSecret,
    zapierWebhookSecret: config.zapierWebhookSecret,
    aiConfig: config.ai,
    telegramConfig: config.telegram,
    retryConfig: config.retry,
    // Encryption key for keys saved from the dashboard; kept next to the database, never in it.
    keyFilePath: join(dirname(config.databasePath), '.monitor-key'),
    auth: {
      // Login is on unless explicitly turned off (only for isolated local testing).
      enabled: process.env.AUTH_DISABLED?.trim() !== 'true',
      allowSignup: process.env.ALLOW_SIGNUP?.trim() === 'true',
      trustProxy: process.env.TRUST_PROXY?.trim() === 'true',
    },
  });

  retryWorker.start();
  overdueWorker.start();

  const server = app.listen(config.port, config.host, () => {
    logger.info('Server listening', {
      host: config.host,
      port: config.port,
      nodeEnv: config.nodeEnv,
    });
  });

  const shutdown = (signal: string): void => {
    logger.info('Shutdown signal received', { signal });
    void Promise.all([retryWorker.stop(), overdueWorker.stop()]).then(() => {
      server.close(() => {
        db.close();
        logger.info('Server and database closed cleanly');
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer();
