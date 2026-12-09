import type { TelegramConfig } from '../config/env.js';
import type { Logger } from '../utils/logger.js';
import { sanitizeDiagnosticText } from '../utils/sanitizer.js';
import type { FetchLike } from './aiSummaryService.js';

export interface TelegramSendResult {
  ok: boolean;
  errorMessage: string | null;
  /** True when no HTTP answer came back at all (connection reset, DNS failure). */
  networkError?: boolean;
}

/**
 * Masks a destination identifier (such as a Telegram chat ID) before persistence or logging.
 */
export function maskTelegramDestination(destination: string | null | undefined): string {
  const trimmed = destination?.trim();
  if (!trimmed) {
    return 'unconfigured';
  }
  if (trimmed.length <= 4) {
    return '***';
  }
  return `***${trimmed.slice(-4)}`;
}

export class TelegramService {
  private config: TelegramConfig;
  private readonly logger: Logger;
  private readonly fetchImpl: FetchLike;

  /** Pause before the single retry after a network-level failure. */
  public networkRetryDelayMs = 750;

  constructor(config: TelegramConfig, logger: Logger, fetchImpl: FetchLike = globalThis.fetch) {
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
  }

  /** Swaps in new settings (for example a bot token saved from the dashboard). */
  public useConfig(config: TelegramConfig): void {
    this.config = config;
  }

  public get currentConfig(): Readonly<TelegramConfig> {
    return this.config;
  }

  /**
   * Checks a bot token (getMe) and, when given, that the bot can see the chat (getChat).
   * Never logs or returns the token or the chat ID.
   */
  public async verifyCredentials(
    botToken: string,
    chatId: string | null
  ): Promise<{ ok: boolean; message: string; botName?: string }> {
    const call = async (method: string, body?: Record<string, unknown>) => {
      const response = await this.fetchImpl(`${this.config.apiBaseUrl}/bot${botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; description?: string; result?: { username?: string } }
        | null;
      return { status: response.status, payload };
    };
    try {
      const me = await call('getMe');
      if (me.payload?.ok !== true) {
        return { ok: false, message: 'Telegram rejected this bot token. Copy it again from @BotFather.' };
      }
      const botName = typeof me.payload.result?.username === 'string' ? `@${me.payload.result.username}` : 'your bot';
      if (chatId) {
        const chat = await call('getChat', { chat_id: chatId });
        if (chat.payload?.ok !== true) {
          return {
            ok: false,
            botName,
            message: `The token works (${botName}), but it cannot see that chat. Open your bot in Telegram, press Start, then check the chat ID.`,
          };
        }
      }
      return { ok: true, botName, message: `Connected to ${botName}.` };
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      return { ok: false, message: `Could not reach Telegram (${reason}). Check the internet connection.` };
    }
  }

  /** Time zone used for human-readable times in alerts. */
  public get timeZone(): string {
    return this.config.timeZone ?? 'UTC';
  }

  /** Optional private dashboard address included in alerts. */
  public get n8nBaseUrl(): string | null {
    return this.config.n8nBaseUrl ?? null;
  }

  public get dashboardUrl(): string | null {
    return this.config.dashboardUrl ?? null;
  }

  public resolveDestination(workflowDestination: string | null): string | null {
    const wfDest = workflowDestination?.trim();
    if (wfDest) {
      return wfDest;
    }
    return this.config.defaultChatId?.trim() || null;
  }

  public hasBotToken(): boolean {
    return Boolean(this.config.botToken);
  }

  public isConfigured(workflowDestination: string | null): boolean {
    return Boolean(this.config.botToken && this.resolveDestination(workflowDestination));
  }

  /**
   * Sends a sanitized alert message via the Telegram Bot API without logging tokens or chat IDs.
   */
  public async sendMessage(
    chatId: string,
    text: string,
    buttons: Array<{ text: string; url: string }> = []
  ): Promise<TelegramSendResult> {
    let first = await this.sendOnce(chatId, text, buttons);
    // A network-level failure (no HTTP answer at all, e.g. Telegram closed an idle keep-alive
    // connection) happens before the message is accepted, so one quick retry cannot duplicate it.
    if (!first.ok && first.networkError) {
      await new Promise((resolve) => setTimeout(resolve, this.networkRetryDelayMs));
      first = await this.sendOnce(chatId, text, buttons);
    }
    // If Telegram refuses the buttons (for example a link it does not accept), still deliver the text.
    if (!first.ok && buttons.length > 0 && /HTTP 400|button|URL/i.test(first.errorMessage ?? '')) {
      this.logger.warn('Telegram refused link buttons; resending without them');
      return this.sendOnce(chatId, text, []);
    }
    return first;
  }

  private async sendOnce(
    chatId: string,
    text: string,
    buttons: Array<{ text: string; url: string }>
  ): Promise<TelegramSendResult> {
    if (!this.config.botToken || !chatId.trim()) {
      return {
        ok: false,
        errorMessage: 'Telegram configuration missing (bot token or destination chat ID).',
      };
    }

    const url = `${this.config.apiBaseUrl}/bot${this.config.botToken}/sendMessage`;

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: chatId.trim(),
          text: sanitizeDiagnosticText(text),
          disable_web_page_preview: true,
          ...(buttons.length > 0
            ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, url: b.url }))] } }
            : {}),
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });

      if (!response.ok) {
        this.logger.warn('Telegram API returned non-OK HTTP status', {
          statusCode: response.status,
        });
        return {
          ok: false,
          errorMessage: `Telegram API HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as { ok?: boolean; description?: string };
      if (!payload || payload.ok !== true) {
        const desc =
          typeof payload?.description === 'string'
            ? sanitizeDiagnosticText(payload.description)
            : 'Telegram API returned ok=false';
        this.logger.warn('Telegram API rejected message delivery');
        return {
          ok: false,
          errorMessage: desc,
        };
      }

      return { ok: true, errorMessage: null };
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
      const code = typeof cause?.code === 'string' ? cause.code : undefined;
      this.logger.warn('Telegram message delivery failed', { reason: errorName, ...(code ? { code } : {}) });
      return {
        ok: false,
        errorMessage: `Telegram delivery failed (${errorName})`,
        // TimeoutError means the request may have reached Telegram, so it is not retried.
        networkError: errorName === 'TypeError',
      };
    }
  }
}
