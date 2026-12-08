import dotenv from 'dotenv';
import { validateSafeCallbackUrl } from '../utils/urlSecurity.js';

dotenv.config({ quiet: true });

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface MonitoringRulesConfig {
  delayThresholdMs: number;
  failureThresholdCount: number;
  failureWindowMs: number;
  healthWindowSize: number;
  healthDegradedThreshold: number;
  healthCriticalThreshold: number;
  overduePollIntervalMs?: number;
}

export type AiProviderType = 'disabled' | 'openai-compatible' | 'gemini';

export interface AiConfig {
  provider: AiProviderType;
  model: string | null;
  endpoint: string | null;
  apiKey: string | null;
  timeoutMs: number;
}

export interface TelegramConfig {
  botToken: string | null;
  defaultChatId: string | null;
  apiBaseUrl: string;
  timeoutMs: number;
  /** IANA time zone used for human-readable times in alerts (default UTC). */
  timeZone?: string;
  /** Optional private dashboard address included in alerts so users can open the incident. */
  dashboardUrl?: string | null;
  /** Optional n8n address (e.g. https://you.app.n8n.cloud) used to link straight to a failed run. */
  n8nBaseUrl?: string | null;
}

export interface RetryConfig {
  maxAttempts: number;
  firstDelayMs: number;
  secondDelayMs: number;
  pollIntervalMs: number;
  callbackTimeoutMs: number;
  claimLeaseMs: number;
  callbackUrls: {
    n8n: string | null;
    zapier: string | null;
  };
  workflowCallbacks: Record<string, string>;
  callbackSecret: string | null;
  allowLocalhostCallbacks: boolean;
}

export interface AppConfig {
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  databasePath: string;
  logLevel: LogLevel;
  n8nWebhookSecret: string | null;
  zapierWebhookSecret: string | null;
  monitoring: MonitoringRulesConfig;
  ai: AiConfig;
  telegram: TelegramConfig;
  retry: RetryConfig;
}

const VALID_NODE_ENVS: ReadonlySet<string> = new Set(['development', 'test', 'production']);
const VALID_LOG_LEVELS: ReadonlySet<string> = new Set(['error', 'warn', 'info', 'debug']);
const VALID_AI_PROVIDERS: ReadonlySet<string> = new Set([
  'disabled',
  'openai-compatible',
  'gemini',
]);

function validateExternalUrl(raw: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${name} URL.`);
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error(`${name} must use HTTPS (except localhost/127.0.0.1 for local testing).`);
  }
  return raw.replace(/\/+$/, '');
}

function parsePositiveInt(
  raw: string | undefined,
  defaultValue: number,
  name: string,
  min = 1
): number {
  const valueStr = raw?.trim();
  if (!valueStr) {
    return defaultValue;
  }
  const parsed = Number(valueStr);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`Invalid ${name} "${valueStr}". Expected an integer >= ${min}.`);
  }
  return parsed;
}

function parsePercentage(raw: string | undefined, defaultValue: number, name: string): number {
  const valueStr = raw?.trim();
  if (!valueStr) {
    return defaultValue;
  }
  const parsed = Number(valueStr);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`Invalid ${name} "${valueStr}". Expected a number between 0 and 100.`);
  }
  return parsed;
}

/**
 * Loads and validates environment configuration for the backend process.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawNodeEnv = env.NODE_ENV?.trim() || 'development';
  if (!VALID_NODE_ENVS.has(rawNodeEnv)) {
    throw new Error(`Invalid NODE_ENV "${rawNodeEnv}". Expected development, test, or production.`);
  }

  const rawPort = env.PORT?.trim() || '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}". Expected an integer between 0 and 65535.`);
  }

  // Bind to loopback by default: /api has no built-in login, so exposing it must be a deliberate choice.
  const host = env.HOST?.trim() || '127.0.0.1';

  const databasePath = env.DATABASE_PATH?.trim() || './data/monitor.db';
  if (databasePath.length === 0) {
    throw new Error('DATABASE_PATH must not be empty.');
  }

  const rawLogLevel = env.LOG_LEVEL?.trim() || 'info';
  if (!VALID_LOG_LEVELS.has(rawLogLevel)) {
    throw new Error(`Invalid LOG_LEVEL "${rawLogLevel}". Expected error, warn, info, or debug.`);
  }

  const delayThresholdSeconds = parsePositiveInt(
    env.DELAY_THRESHOLD_SECONDS,
    300,
    'DELAY_THRESHOLD_SECONDS'
  );
  const failureThresholdCount = parsePositiveInt(
    env.FAILURE_THRESHOLD_COUNT,
    3,
    'FAILURE_THRESHOLD_COUNT'
  );
  const failureWindowSeconds = parsePositiveInt(
    env.FAILURE_WINDOW_SECONDS,
    600,
    'FAILURE_WINDOW_SECONDS'
  );
  const healthWindowSize = parsePositiveInt(
    env.HEALTH_WINDOW_SIZE,
    20,
    'HEALTH_WINDOW_SIZE'
  );
  const healthDegradedThreshold = parsePercentage(
    env.HEALTH_DEGRADED_THRESHOLD,
    95,
    'HEALTH_DEGRADED_THRESHOLD'
  );
  const healthCriticalThreshold = parsePercentage(
    env.HEALTH_CRITICAL_THRESHOLD,
    80,
    'HEALTH_CRITICAL_THRESHOLD'
  );
  const overduePollIntervalMs = parsePositiveInt(
    env.OVERDUE_POLL_INTERVAL_MS,
    10000,
    'OVERDUE_POLL_INTERVAL_MS',
    10
  );

  if (healthCriticalThreshold > healthDegradedThreshold) {
    throw new Error(
      'HEALTH_CRITICAL_THRESHOLD must be less than or equal to HEALTH_DEGRADED_THRESHOLD.'
    );
  }

  const n8nWebhookSecret = env.N8N_WEBHOOK_SECRET?.trim() || null;
  const zapierWebhookSecret = env.ZAPIER_WEBHOOK_SECRET?.trim() || null;

  const rawAiProvider = env.AI_PROVIDER?.trim().toLowerCase() || 'disabled';
  if (!VALID_AI_PROVIDERS.has(rawAiProvider)) {
    throw new Error(
      `Invalid AI_PROVIDER "${rawAiProvider}". Expected disabled, openai-compatible, or gemini.`
    );
  }
  const aiModel = env.AI_MODEL?.trim() || null;
  const rawAiEndpoint = env.AI_ENDPOINT?.trim() || null;
  const aiEndpoint = rawAiEndpoint ? validateExternalUrl(rawAiEndpoint, 'AI_ENDPOINT') : null;
  const aiApiKey =
    env.AI_API_KEY?.trim() ||
    (rawAiProvider === 'gemini' ? env.GEMINI_API_KEY?.trim() : null) ||
    null;
  const aiTimeoutMs = parsePositiveInt(env.AI_TIMEOUT_MS, 5000, 'AI_TIMEOUT_MS');

  const telegramBotToken = env.TELEGRAM_BOT_TOKEN?.trim() || null;
  const telegramDefaultChatId = env.TELEGRAM_DEFAULT_CHAT_ID?.trim() || null;
  const rawTelegramBaseUrl = env.TELEGRAM_API_BASE_URL?.trim() || 'https://api.telegram.org';
  const telegramApiBaseUrl = validateExternalUrl(rawTelegramBaseUrl, 'TELEGRAM_API_BASE_URL');
  const alertTimeZone = env.ALERT_TIMEZONE?.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: alertTimeZone });
  } catch {
    throw new Error(`Invalid ALERT_TIMEZONE "${alertTimeZone}". Use an IANA name such as UTC or Asia/Kolkata.`);
  }
  const rawDashboardUrl = env.DASHBOARD_URL?.trim() || null;
  let dashboardUrl: string | null = null;
  if (rawDashboardUrl) {
    let parsedDashboard: URL;
    try {
      parsedDashboard = new URL(rawDashboardUrl);
    } catch {
      throw new Error('Invalid DASHBOARD_URL. Expected a full http(s) address.');
    }
    if (parsedDashboard.protocol !== 'https:' && parsedDashboard.protocol !== 'http:') {
      throw new Error('Invalid DASHBOARD_URL. Expected a full http(s) address.');
    }
    if (parsedDashboard.username || parsedDashboard.password || parsedDashboard.search) {
      throw new Error('DASHBOARD_URL must not contain credentials or query parameters.');
    }
    dashboardUrl = parsedDashboard.toString().replace(/\/+$/, '');
  }
  const rawN8nBaseUrl = env.N8N_BASE_URL?.trim() || null;
  let n8nBaseUrl: string | null = null;
  if (rawN8nBaseUrl) {
    let parsedN8n: URL;
    try {
      parsedN8n = new URL(rawN8nBaseUrl);
    } catch {
      throw new Error('Invalid N8N_BASE_URL. Expected a full https address such as https://you.app.n8n.cloud.');
    }
    if (parsedN8n.protocol !== 'https:' && parsedN8n.protocol !== 'http:') {
      throw new Error('Invalid N8N_BASE_URL. Expected a full http(s) address.');
    }
    if (parsedN8n.username || parsedN8n.password || parsedN8n.search) {
      throw new Error('N8N_BASE_URL must not contain credentials or query parameters.');
    }
    n8nBaseUrl = parsedN8n.origin;
  }
  const telegramTimeoutMs = parsePositiveInt(
    env.TELEGRAM_TIMEOUT_MS,
    5000,
    'TELEGRAM_TIMEOUT_MS'
  );

  const allowLocalhostCallbacks = env.RETRY_ALLOW_LOCALHOST_CALLBACKS?.trim() === 'true';
  const retryMaxAttempts = parsePositiveInt(env.RETRY_MAX_ATTEMPTS, 2, 'RETRY_MAX_ATTEMPTS', 0);
  const retryFirstDelaySeconds = parsePositiveInt(
    env.RETRY_FIRST_DELAY_SECONDS,
    30,
    'RETRY_FIRST_DELAY_SECONDS'
  );
  const retrySecondDelaySeconds = parsePositiveInt(
    env.RETRY_SECOND_DELAY_SECONDS,
    60,
    'RETRY_SECOND_DELAY_SECONDS'
  );
  const retryPollIntervalMs = parsePositiveInt(
    env.RETRY_POLL_INTERVAL_MS,
    1000,
    'RETRY_POLL_INTERVAL_MS',
    10
  );
  const retryCallbackTimeoutMs = parsePositiveInt(
    env.RETRY_CALLBACK_TIMEOUT_MS,
    5000,
    'RETRY_CALLBACK_TIMEOUT_MS'
  );
  const retryClaimLeaseSeconds = parsePositiveInt(
    env.RETRY_CLAIM_LEASE_SECONDS,
    30,
    'RETRY_CLAIM_LEASE_SECONDS'
  );
  const rawN8nCallback = env.RETRY_CALLBACK_URL_N8N?.trim() || null;
  const rawZapierCallback = env.RETRY_CALLBACK_URL_ZAPIER?.trim() || null;
  const n8nCallbackUrl = rawN8nCallback
    ? validateSafeCallbackUrl(rawN8nCallback, { allowLocalhostHttp: allowLocalhostCallbacks })
    : null;
  const zapierCallbackUrl = rawZapierCallback
    ? validateSafeCallbackUrl(rawZapierCallback, { allowLocalhostHttp: allowLocalhostCallbacks })
    : null;

  const workflowCallbacks: Record<string, string> = {};
  const rawWorkflowCallbacks = env.RETRY_CALLBACK_WORKFLOWS_JSON?.trim();
  if (rawWorkflowCallbacks) {
    let parsedMap: unknown;
    try {
      parsedMap = JSON.parse(rawWorkflowCallbacks);
    } catch {
      throw new Error('RETRY_CALLBACK_WORKFLOWS_JSON must be valid JSON.');
    }
    if (!parsedMap || typeof parsedMap !== 'object' || Array.isArray(parsedMap)) {
      throw new Error('RETRY_CALLBACK_WORKFLOWS_JSON must be a JSON object.');
    }
    for (const [key, value] of Object.entries(parsedMap)) {
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`Invalid callback URL for workflow key "${key}".`);
      }
      workflowCallbacks[key] = validateSafeCallbackUrl(value, {
        allowLocalhostHttp: allowLocalhostCallbacks,
      });
    }
  }

  const retryCallbackSecret = env.RETRY_CALLBACK_SECRET?.trim() || null;

  return {
    nodeEnv: rawNodeEnv as NodeEnv,
    host,
    port,
    databasePath,
    logLevel: rawLogLevel as LogLevel,
    n8nWebhookSecret,
    zapierWebhookSecret,
    monitoring: {
      delayThresholdMs: delayThresholdSeconds * 1000,
      failureThresholdCount,
      failureWindowMs: failureWindowSeconds * 1000,
      healthWindowSize,
      healthDegradedThreshold,
      healthCriticalThreshold,
      overduePollIntervalMs,
    },
    ai: {
      provider: rawAiProvider as AiProviderType,
      model: aiModel,
      endpoint: aiEndpoint,
      apiKey: aiApiKey,
      timeoutMs: aiTimeoutMs,
    },
    telegram: {
      botToken: telegramBotToken,
      defaultChatId: telegramDefaultChatId,
      apiBaseUrl: telegramApiBaseUrl,
      timeoutMs: telegramTimeoutMs,
      timeZone: alertTimeZone,
      dashboardUrl,
      n8nBaseUrl,
    },
    retry: {
      maxAttempts: retryMaxAttempts,
      firstDelayMs: retryFirstDelaySeconds * 1000,
      secondDelayMs: retrySecondDelaySeconds * 1000,
      pollIntervalMs: retryPollIntervalMs,
      callbackTimeoutMs: retryCallbackTimeoutMs,
      claimLeaseMs: retryClaimLeaseSeconds * 1000,
      callbackUrls: {
        n8n: n8nCallbackUrl,
        zapier: zapierCallbackUrl,
      },
      workflowCallbacks,
      callbackSecret: retryCallbackSecret,
      allowLocalhostCallbacks,
    },
  };
}
