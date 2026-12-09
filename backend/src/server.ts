import { dirname, join } from 'node:path';
import { createBackendRuntime } from './app.js';
import { loadConfig } from './config/env.js';
import { openConfiguredDatabase } from './db/connection.js';
import { runMigrations } from './db/migrations.js';
import { createLogger } from './utils/logger.js';

/**
 * Where this server runs, for the setup page. Render sets RENDER_SERVICE_NAME and
 * RENDER_EXTERNAL_URL itself; PUBLIC_API_URL overrides the public webhook address elsewhere.
 */
function resolveHosting(databaseUrl: string | null): { settingsPlace: string | null; webhookBaseUrl: string | null } {
  const renderService = process.env.RENDER_SERVICE_NAME?.trim() || null;
  const settingsPlace = renderService
    ? `Render → ${renderService} → Environment`
    : databaseUrl
      ? "your hosting provider's environment settings"
      : null;
  let webhookBaseUrl: string | null = null;
  const rawPublic = process.env.PUBLIC_API_URL?.trim() || process.env.RENDER_EXTERNAL_URL?.trim() || null;
  if (rawPublic) {
    try {
      const url = new URL(rawPublic);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search) {
        webhookBaseUrl = url.toString().replace(/\/+$/, '');
      }
    } catch {
      // Ignore a malformed value; the setup page falls back to its own address.
    }
  }
  return { settingsPlace, webhookBaseUrl };
}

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
    hosting: resolveHosting(databaseUrl),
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
      // Sign-up is open unless explicitly turned off; only the owner (first account) can change settings.
      allowSignup: process.env.ALLOW_SIGNUP?.trim() !== 'false',
      trustProxy: process.env.TRUST_PROXY?.trim() === 'true',
      ownerSetupCode: process.env.OWNER_SETUP_CODE?.trim() || null,
      // Forgotten owner password: set this on the host, restart, sign in, then remove it.
      ownerResetPassword: process.env.OWNER_RESET_PASSWORD || null,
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
