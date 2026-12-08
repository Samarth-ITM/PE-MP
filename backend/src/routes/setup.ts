import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../db/db.js';
import type { RetryConfig } from '../config/env.js';
import { HttpError } from '../errors/httpErrors.js';
import { formatTestMessage } from '../services/alertFormatter.js';
import type { AiSummaryService } from '../services/aiSummaryService.js';
import type { TelegramService } from '../services/telegramService.js';
import type { KeySource, KeyStore } from '../services/keyStore.js';

export interface HostingInfo {
  /** Where settings are changed on a hosted server, e.g. "Render → my-api → Environment". Null when local. */
  settingsPlace: string | null;
  /** Public address n8n and Zapier should send webhooks to. Null when unknown (the page then uses its own). */
  webhookBaseUrl: string | null;
}

export interface SetupRouterDeps {
  db: Db;
  aiService: AiSummaryService;
  telegramService: TelegramService;
  n8nWebhookSecret?: string | null;
  zapierWebhookSecret?: string | null;
  retryConfig: RetryConfig;
  /** Where the server runs, so the setup page can give the right instructions. */
  hosting?: HostingInfo;
  /** Minimum time between test sends, to avoid spamming the chat or the AI bill. */
  testCooldownMs?: number;
  /** Bring-your-own-key support. Absent in setups that only use backend/.env. */
  keys?: {
    store: KeyStore;
    /** Re-reads stored keys into the running services. */
    apply: () => void;
    envHas: { geminiKey: boolean; botToken: boolean; chatId: boolean };
    defaultGeminiModel: string;
  };
}

const GEMINI_KEY = /^[A-Za-z0-9_\-]{20,200}$/;
const MODEL_NAME = /^[a-z0-9][a-z0-9.\-]{1,62}$/;
const BOT_TOKEN = /^\d{5,15}:[A-Za-z0-9_\-]{20,80}$/;
const CHAT_ID = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/;

function readField(body: unknown, field: string): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'BAD_REQUEST', 'Request body must be a JSON object.');
  }
  const value = (body as Record<string, unknown>)[field];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'BAD_REQUEST', `${field} must be text.`);
  return value.trim();
}

const TEST_TELEGRAM_MESSAGE = formatTestMessage();

/**
 * Setup checks for the dashboard. Reports only whether each setting is present, never its value.
 * Keys can come from backend/.env or be saved here (encrypted, write-only); values are never returned.
 */
export function createSetupRouter(deps: SetupRouterDeps): Router {
  const router = Router();
  const cooldownMs = deps.testCooldownMs ?? 15_000;
  const lastTestAt: Record<string, number> = { telegram: 0, ai: 0, saveTelegram: 0, saveGemini: 0 };

  const enforceCooldown = (kind: 'telegram' | 'ai' | 'saveTelegram' | 'saveGemini', ms = cooldownMs): void => {
    const now = Date.now();
    if (now - lastTestAt[kind] < ms) {
      throw new HttpError(429, 'TOO_MANY_REQUESTS', 'Please wait a few seconds before testing again.');
    }
    lastTestAt[kind] = now;
  };

  router.get('/status', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = (await deps.db.all(`SELECT source_platform, COUNT(*) AS count, MAX(received_at) AS last_at
           FROM executions GROUP BY source_platform`)) as Array<{ source_platform: string; count: number; last_at: string | null }>;
      const events = (platform: string) => {
        const row = rows.find((r) => r.source_platform === platform);
        return { eventsReceived: row?.count ?? 0, lastEventAt: row?.last_at ?? null };
      };

      const keys = deps.keys;
      // Which saved keys exist (read once; values are never returned).
      const saved = {
        GEMINI_API_KEY: keys ? await keys.store.has('GEMINI_API_KEY') : false,
        TELEGRAM_BOT_TOKEN: keys ? await keys.store.has('TELEGRAM_BOT_TOKEN') : false,
        TELEGRAM_DEFAULT_CHAT_ID: keys ? await keys.store.has('TELEGRAM_DEFAULT_CHAT_ID') : false,
      };
      const source = (stored: keyof typeof saved, fromEnv: boolean): KeySource =>
        saved[stored] ? 'dashboard' : fromEnv ? 'env' : 'none';
      res.status(200).json({
        ai: {
          ...deps.aiService.describe(),
          keySource: keys ? source('GEMINI_API_KEY', keys.envHas.geminiKey) : deps.aiService.isConfigured() ? 'env' : 'none',
        },
        keysEditable: Boolean(keys),
        hosting: {
          hosted: Boolean(deps.hosting?.settingsPlace),
          settingsPlace: deps.hosting?.settingsPlace ?? null,
          webhookBaseUrl: deps.hosting?.webhookBaseUrl ?? null,
        },
        telegram: {
          botTokenConfigured: deps.telegramService.hasBotToken(),
          defaultChatConfigured: Boolean(deps.telegramService.resolveDestination(null)),
          ready: deps.telegramService.isConfigured(null),
          timeZone: deps.telegramService.timeZone,
          dashboardLinkConfigured: Boolean(deps.telegramService.dashboardUrl),
          tokenSource: keys ? source('TELEGRAM_BOT_TOKEN', keys.envHas.botToken) : deps.telegramService.hasBotToken() ? 'env' : 'none',
          chatSource: keys
            ? source('TELEGRAM_DEFAULT_CHAT_ID', keys.envHas.chatId)
            : deps.telegramService.resolveDestination(null) ? 'env' : 'none',
        },
        n8n: { secretConfigured: Boolean(deps.n8nWebhookSecret), ...events('n8n') },
        zapier: { secretConfigured: Boolean(deps.zapierWebhookSecret), ...events('zapier') },
        retries: {
          n8nCallbackConfigured: Boolean(deps.retryConfig.callbackUrls.n8n),
          zapierCallbackConfigured: Boolean(deps.retryConfig.callbackUrls.zapier),
          workflowCallbackCount: Object.keys(deps.retryConfig.workflowCallbacks).length,
          n8nWorkflowCallbackCount: Object.keys(deps.retryConfig.workflowCallbacks).filter((k) => k.startsWith('n8n:')).length,
          zapierWorkflowCallbackCount: Object.keys(deps.retryConfig.workflowCallbacks).filter((k) => k.startsWith('zapier:')).length,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/test-telegram', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const destination = deps.telegramService.resolveDestination(null);
      if (!deps.telegramService.isConfigured(null) || !destination) {
        res.status(200).json({
          ok: false,
          message:
            'Telegram is not set up yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_DEFAULT_CHAT_ID to backend/.env and restart the server.',
        });
        return;
      }
      enforceCooldown('telegram');
      const result = await deps.telegramService.sendMessage(destination, TEST_TELEGRAM_MESSAGE);
      res.status(200).json(
        result.ok
          ? { ok: true, message: 'Test message sent. Check your Telegram chat.' }
          : {
              ok: false,
              message: `Telegram did not accept the message (${result.errorMessage ?? 'unknown error'}). Check the bot token, make sure you sent /start to the bot, and check the chat ID.`,
            }
      );
    } catch (error) {
      next(error);
    }
  });

  router.post('/test-ai', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!deps.aiService.isConfigured()) {
        res.status(200).json({
          ok: false,
          message:
            'AI explanations are not set up. Add AI_PROVIDER=gemini, AI_MODEL and GEMINI_API_KEY (or AI_API_KEY) to backend/.env and restart the server. Built-in explanations are used until then.',
        });
        return;
      }
      enforceCooldown('ai');
      // A made-up sample error; nothing is stored.
      const result = await deps.aiService.summarizeIncident({
        sourcePlatform: 'n8n',
        workflowName: 'Setup check (sample)',
        incidentType: 'FAILURE',
        errorCategory: 'http_503',
        severity: 'DEGRADED',
        failureCount: 1,
        sanitizedDiagnosticError: 'HTTP 503 Service Unavailable',
        failedStep: 'HTTP Request',
      });
      res.status(200).json(
        result.status === 'GENERATED'
          ? { ok: true, message: 'The AI model answered with a valid explanation.', sample: result.explanation }
          : {
              ok: false,
              message:
                'The AI model did not return a usable answer (wrong key or model name, timeout, or invalid output). Built-in explanations will be used instead. Check the server log for the reason.',
            }
      );
    } catch (error) {
      next(error);
    }
  });

  // ---- Bring your own key. Values are write-only: no endpoint ever returns them. ----
  const requireKeys = () => {
    if (!deps.keys) throw new HttpError(404, 'NOT_FOUND', 'Saving keys from the dashboard is not enabled.');
    return deps.keys;
  };

  router.put('/keys/gemini', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const keys = requireKeys();
      const apiKey = readField(req.body, 'apiKey');
      const model = readField(req.body, 'model');
      if (apiKey !== undefined && !GEMINI_KEY.test(apiKey)) {
        throw new HttpError(400, 'BAD_REQUEST', 'That does not look like a Gemini API key. Copy the whole key from Google AI Studio.');
      }
      if (model !== undefined && !MODEL_NAME.test(model)) {
        throw new HttpError(400, 'BAD_REQUEST', 'Model names look like gemini-2.5-flash.');
      }
      const current = deps.aiService.currentConfig;
      const effectiveKey = apiKey ?? (current.provider === 'gemini' ? current.apiKey : null);
      if (!effectiveKey) throw new HttpError(400, 'BAD_REQUEST', 'Enter a Gemini API key.');
      const effectiveModel =
        model ?? await keys.store.get('AI_MODEL') ?? (current.provider === 'gemini' ? current.model : null) ?? keys.defaultGeminiModel;
      enforceCooldown('saveGemini', 3000);
      const check = await deps.aiService.verifyGeminiKey(effectiveKey, effectiveModel);
      if (!check.ok) {
        res.status(200).json({ ok: false, message: check.message });
        return;
      }
      if (apiKey !== undefined) await keys.store.set('GEMINI_API_KEY', apiKey);
      if (model !== undefined) await keys.store.set('AI_MODEL', model);
      keys.apply();
      res.status(200).json({ ok: true, message: `${check.message} Saved. New problems will use it right away.` });
    } catch (error) {
      next(error);
    }
  });

  router.put('/keys/telegram', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const keys = requireKeys();
      const botToken = readField(req.body, 'botToken');
      const chatId = readField(req.body, 'chatId');
      if (botToken === undefined && chatId === undefined) {
        throw new HttpError(400, 'BAD_REQUEST', 'Enter a bot token, a chat ID, or both.');
      }
      if (botToken !== undefined && !BOT_TOKEN.test(botToken)) {
        throw new HttpError(400, 'BAD_REQUEST', 'Bot tokens look like 123456789:AA... Copy the whole token from @BotFather.');
      }
      if (chatId !== undefined && !CHAT_ID.test(chatId)) {
        throw new HttpError(400, 'BAD_REQUEST', 'A chat ID is a number such as 123456789 or -1001234567890.');
      }
      const current = deps.telegramService.currentConfig;
      const effectiveToken = botToken ?? current.botToken;
      if (!effectiveToken) throw new HttpError(400, 'BAD_REQUEST', 'Enter a bot token first.');
      const effectiveChat = chatId ?? current.defaultChatId ?? null;
      enforceCooldown('saveTelegram', 3000);
      const check = await deps.telegramService.verifyCredentials(effectiveToken, effectiveChat);
      if (!check.ok) {
        res.status(200).json({ ok: false, message: check.message });
        return;
      }
      if (botToken !== undefined) await keys.store.set('TELEGRAM_BOT_TOKEN', botToken);
      if (chatId !== undefined) await keys.store.set('TELEGRAM_DEFAULT_CHAT_ID', chatId);
      keys.apply();
      res.status(200).json({
        ok: true,
        message: `${check.message} Saved.${effectiveChat ? ' Use "Send a Telegram test message" to confirm delivery.' : ' Add a chat ID so alerts have somewhere to go.'}`,
      });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/keys/:group', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const keys = requireKeys();
      const group = req.params.group;
      if (group === 'gemini') {
        await keys.store.remove('GEMINI_API_KEY');
        await keys.store.remove('AI_MODEL');
      } else if (group === 'telegram') {
        await keys.store.remove('TELEGRAM_BOT_TOKEN');
        await keys.store.remove('TELEGRAM_DEFAULT_CHAT_ID');
      } else {
        throw new HttpError(404, 'NOT_FOUND', 'Unknown key group.');
      }
      keys.apply();
      res.status(200).json({ ok: true, message: 'Removed. The monitor now uses backend/.env for this, if it is set there.' });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
