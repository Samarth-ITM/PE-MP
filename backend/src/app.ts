import express, { type Express } from 'express';
import type { Db } from './db/db.js';
import {
  loadConfig,
  type AiConfig,
  type MonitoringRulesConfig,
  type RetryConfig,
  type TelegramConfig,
} from './config/env.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createApiRouter } from './routes/api.js';
import { createHealthRouter } from './routes/health.js';
import { createSetupRouter, type HostingInfo } from './routes/setup.js';
import { createN8nWebhookRouter } from './routes/n8nWebhook.js';
import { createZapierWebhookRouter } from './routes/zapierWebhook.js';
import { AiSummaryService, type FetchLike } from './services/aiSummaryService.js';
import { IncidentNotificationService } from './services/incidentNotificationService.js';
import { MonitoringService } from './services/monitoringService.js';
import { OverdueEvaluationWorker } from './services/overdueWorker.js';
import { RetryWorker } from './services/retryWorker.js';
import { TelegramService } from './services/telegramService.js';
import { KeyStore } from './services/keyStore.js';
import { AuthService } from './services/authService.js';
import { createDemoRouter } from './routes/demo.js';
import { createAuthRouter, requireLogin, requireOwnerForChanges } from './routes/auth.js';
import { createAgentRouter } from './routes/agent.js';
import { HttpError } from './errors/httpErrors.js';
import type { Logger } from './utils/logger.js';

export interface AppDependencies {
  db: Db;
  logger: Logger;
  monitoringConfig?: MonitoringRulesConfig;
  n8nWebhookSecret?: string | null;
  zapierWebhookSecret?: string | null;
  aiConfig?: AiConfig;
  telegramConfig?: TelegramConfig;
  retryConfig?: RetryConfig;
  fetchImpl?: FetchLike;
  /**
   * File holding the encryption key for dashboard-saved keys. Omit for a per-process key
   * (tests); set to null to turn off saving keys from the dashboard.
   */
  keyFilePath?: string | null;
  /** Hosted deployments: secret used to encrypt dashboard-saved keys (instead of a key file). */
  settingsEncryptionKey?: string | null;
  /** Where the server runs (hosted settings page, public webhook address). */
  hosting?: HostingInfo;
  /** Dashboard login. Off when omitted (tests); the real server turns it on. */
  auth?: { enabled: boolean; allowSignup?: boolean; ownerSetupCode?: string | null;
    trustProxy?: boolean; ownerResetPassword?: string | null };
}

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Stops a page on another site from making your browser send changes to the API. Changes are
 * accepted from the API's own origin, from loopback, and from the dashboard's configured address
 * (DASHBOARD_URL). The last one matters when the dashboard is a separate static site that forwards
 * /api/* here: the request then carries the dashboard's Origin but the API's Host.
 */
function createSameOriginGuard(trustedOrigin: () => string | null) {
  return (req: express.Request, _res: express.Response, next: express.NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.get('origin');
    if (!origin) return next(); // Non-browser clients (curl, scripts) do not send Origin.
    try {
      const url = new URL(origin);
      if (LOOPBACK_HOSTS.has(url.hostname) || url.host === req.get('host')) return next();
      const trusted = trustedOrigin();
      if (trusted && url.origin === new URL(trusted).origin) return next();
    } catch {
      // fall through
    }
    next(new HttpError(403, 'FORBIDDEN', 'Changes are only accepted from the monitor dashboard itself.'));
  };
}

export interface BackendRuntime {
  app: Express;
  monitoringService: MonitoringService;
  notificationService: IncidentNotificationService;
  retryWorker: RetryWorker;
  overdueWorker: OverdueEvaluationWorker;
}

/**
 * Creates the Express app along with its monitoring, notification, and background workers.
 */
export async function createBackendRuntime({
  db,
  logger,
  monitoringConfig,
  n8nWebhookSecret,
  zapierWebhookSecret,
  aiConfig,
  telegramConfig,
  retryConfig,
  fetchImpl,
  keyFilePath,
  settingsEncryptionKey,
  auth,
  hosting,
}: AppDependencies): Promise<BackendRuntime> {
  const app = express();
  if (auth?.trustProxy) app.set('trust proxy', 1);
  const authService = new AuthService(db);
  const resetTo = auth?.ownerResetPassword;
  if (resetTo) {
    if (resetTo.length < 10) {
      logger.warn('OWNER_RESET_PASSWORD ignored: use at least 10 characters');
    } else if (await authService.resetOwnerPassword(resetTo)) {
      logger.warn('Owner password was reset from OWNER_RESET_PASSWORD. You can remove that setting now.');
    }
  }
  const defaults = loadConfig({});
  const resolvedMonitoringConfig = monitoringConfig ?? defaults.monitoring;
  const resolvedAiConfig = aiConfig ?? defaults.ai;
  const resolvedTelegramConfig = telegramConfig ?? defaults.telegram;
  const resolvedRetryConfig = retryConfig ?? defaults.retry;

  const monitoringService = new MonitoringService(
    db,
    resolvedMonitoringConfig,
    logger,
    resolvedRetryConfig
  );
  const aiService = new AiSummaryService(resolvedAiConfig, logger, fetchImpl);
  const telegramService = new TelegramService(resolvedTelegramConfig, logger, fetchImpl);

  // Bring your own key: keys saved from the dashboard override backend/.env.
  const keyStore = keyFilePath === null && !settingsEncryptionKey ? null : new KeyStore(db, { keyFilePath, encryptionSecret: settingsEncryptionKey });
  const applyStoredKeys = async (): Promise<void> => {
    if (!keyStore) return;
    const geminiKey = await keyStore.get('GEMINI_API_KEY');
    const model = await keyStore.get('AI_MODEL');
    const envIsGemini = resolvedAiConfig.provider === 'gemini';
    if (geminiKey) {
      aiService.useConfig({
        ...resolvedAiConfig,
        provider: 'gemini',
        apiKey: geminiKey,
        model: model ?? (envIsGemini ? resolvedAiConfig.model : null) ?? DEFAULT_GEMINI_MODEL,
        endpoint: envIsGemini ? resolvedAiConfig.endpoint : null,
      });
    } else if (model && envIsGemini) {
      aiService.useConfig({ ...resolvedAiConfig, model });
    } else {
      aiService.useConfig(resolvedAiConfig);
    }
    telegramService.useConfig({
      ...resolvedTelegramConfig,
      botToken: await keyStore.get('TELEGRAM_BOT_TOKEN') ?? resolvedTelegramConfig.botToken,
      defaultChatId: await keyStore.get('TELEGRAM_DEFAULT_CHAT_ID') ?? resolvedTelegramConfig.defaultChatId,
    });
  };
  await applyStoredKeys();
  const notificationService = new IncidentNotificationService(
    db,
    aiService,
    telegramService,
    logger
  );
  const retryWorker = new RetryWorker({
    db,
    retryConfig: resolvedRetryConfig,
    logger,
    notificationService,
    fetchImpl,
  });
  const overdueWorker = new OverdueEvaluationWorker({
    monitoringService,
    notificationService,
    pollIntervalMs: resolvedMonitoringConfig.overduePollIntervalMs ?? 10000,
    logger,
  });

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/health', createHealthRouter(db));
  app.use('/api', createSameOriginGuard(() => telegramService.dashboardUrl));
  app.use('/api/auth', createAuthRouter({
      service: authService,
      allowSignup: auth?.allowSignup ?? false,
      ownerSetupCode: auth?.ownerSetupCode ?? null,
    }));
  if (auth?.enabled) {
    app.use('/api', requireLogin(authService));
    app.use('/api', requireOwnerForChanges(authService));
  }
  app.use(
    '/api/agent',
    createAgentRouter({
      monitoringService,
      auth: authService,
      links: () => ({
        dashboardUrl: telegramService.dashboardUrl,
        n8nBaseUrl: telegramService.n8nBaseUrl,
        timeZone: telegramService.timeZone,
      }),
    })
  );
  app.use(
    '/api/setup',
    createSetupRouter({
      db,
      aiService,
      telegramService,
      n8nWebhookSecret,
      zapierWebhookSecret,
      retryConfig: resolvedRetryConfig,
      hosting,
      keys: keyStore
        ? {
            store: keyStore,
            apply: applyStoredKeys,
            envHas: {
              geminiKey: resolvedAiConfig.provider !== 'disabled' && Boolean(resolvedAiConfig.apiKey),
              botToken: Boolean(resolvedTelegramConfig.botToken),
              chatId: Boolean(resolvedTelegramConfig.defaultChatId),
            },
            defaultGeminiModel: DEFAULT_GEMINI_MODEL,
          }
        : undefined,
    })
  );
  app.use(
    '/api/demo',
    createDemoRouter({
      monitoringService,
      notificationService,
      n8nBaseUrl: () => telegramService.n8nBaseUrl,
      fetchImpl,
      logger,
    })
  );
  app.use(
    '/api',
    createApiRouter(monitoringService, () => ({
      dashboardUrl: telegramService.dashboardUrl,
      n8nBaseUrl: telegramService.n8nBaseUrl,
    }))
  );
  app.use(
    '/webhooks/n8n',
    createN8nWebhookRouter({
      monitoringService,
      notificationService,
      webhookSecret: n8nWebhookSecret,
      logger,
    })
  );
  app.use(
    '/webhooks/zapier',
    createZapierWebhookRouter({
      monitoringService,
      notificationService,
      webhookSecret: zapierWebhookSecret,
      logger,
    })
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return {
    app,
    monitoringService,
    notificationService,
    retryWorker,
    overdueWorker,
  };
}

/**
 * Builds and configures the Express application without starting the HTTP listener or background timers.
 */
export async function createApp(deps: AppDependencies): Promise<Express> {
  return (await createBackendRuntime(deps)).app;
}
