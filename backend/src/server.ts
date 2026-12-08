import { dirname, join } from 'node:path';
import { createBackendRuntime } from './app.js';
import { loadConfig } from './config/env.js';
import { openConfiguredDatabase } from './db/connection.js';
import { runMigrations } from './db/migrations.js';
import { createLogger } from './utils/logger.js';

async function startServer(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const databaseUrl = process.env.DATABASE_URL?.trim() || null;
  const settingsEncryptionKey = process.env.SETTINGS_ENCRYPTION_KEY?.trim() || null;
  if (databaseUrl && !settingsEncryptionKey) {
    // On a hosted database the local key file would vanish with the container,
    // making saved keys unreadable after every restart. Refuse to start instead.
    throw new Error('SETTINGS_ENCRYPTION_KEY must be set when DATABASE_URL is used.');
  }
  const db = openConfiguredDatabase({
    databaseUrl,
    databasePath: config.databasePath,
    databaseSsl: process.env.DATABASE_SSL?.trim() || null,
  });

  const appliedMigrations = await runMigrations(db);
  logger.info('Database initialized', {
    engine: db.dialect,
    appliedMigrations,
  });

  const { app, retryWorker, overdueWorker } = await createBackendRuntime({
    db,
    logger,
    monitoringConfig: config.monitoring,
    n8nWebhookSecret: config.n8nWebhookSecret,
    zapierWebhookSecret: config.zapierWebhookSecret,
    aiConfig: config.ai,
    telegramConfig: config.telegram,
    retryConfig: config.retry,
    // Encryption key for keys saved from the dashboard; kept next to the database, never in it.
    keyFilePath: settingsEncryptionKey ? null : join(dirname(config.databasePath), '.monitor-key'),
    settingsEncryptionKey,
    auth: {
      // Login is on unless explicitly turned off (only for isolated local testing).
      enabled: process.env.AUTH_DISABLED?.trim() !== 'true',
      allowSignup: process.env.ALLOW_SIGNUP?.trim() === 'true',
      trustProxy: process.env.TRUST_PROXY?.trim() === 'true',
      ownerSetupCode: process.env.OWNER_SETUP_CODE?.trim() || null,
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
        void db.close().finally(() => {
          logger.info('Server and database closed cleanly');
          process.exit(0);
        });
      });
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

await startServer();
