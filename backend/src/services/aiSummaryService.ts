import type { AiConfig } from '../config/env.js';
import type {
  IncidentExplanation,
  IncidentSeverity,
  IncidentType,
  SourcePlatform,
} from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';
import {
  buildRuleBasedExplanation,
  cleanText,
  describeErrorCategory,
  findUnsupportedClaim,
  parseAiExplanation,
  platformLabel,
  type ExplanationContext,
} from './incidentExplainer.js';

export type FetchLike = typeof globalThis.fetch;

export interface AiSummaryInput {
  sourcePlatform: SourcePlatform;
  workflowName: string;
  incidentType: IncidentType;
  errorCategory: string;
  severity: IncidentSeverity | null;
  failureCount: number;
  sanitizedDiagnosticError: string | null;
  failedStep?: string | null;
  durationMs?: number | null;
  delayThresholdSeconds?: number;
  /** Verified facts from stored data; given to the AI as context only. */
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  earlierClosedIncidents?: number;
  retryFact?: string | null;
  recoveryVerified?: boolean;
}

export interface AiSummaryResult {
  /** Short plain-language description (kept for API compatibility; equals explanation.whatHappened). */
  summary: string;
  explanation: IncidentExplanation;
  status: 'GENERATED' | 'FALLBACK';
}

const SYSTEM_PROMPT = [
  'You explain automation failures to a non-technical person who is new to n8n and Zapier.',
  'Reply with a single JSON object only, no markdown, with exactly these keys:',
  '"whatHappened" (1-2 plain sentences on what failed, using only the evidence given; briefly explain any technical term such as an HTTP status code),',
  '"impact" (1 sentence on what this likely means for the user; use "may" when unsure; never invent consequences such as lost money, customers, or data the evidence does not mention),',
  '"nextSteps" (array of 1 or 2 short, safe things the user can check in their own n8n or Zapier account; name the failed step when it is given),',
  '"uncertainty" (what information is missing if that limits the explanation, e.g. no error message or no failed step; otherwise null).',
  'Only name a step if it appears as "Failed step" in the input, and only mention status codes that appear in the input.',
  'You have not looked at the user\'s account and have not fixed, retried, or changed anything; never say or imply that you did.',
  'Do not mention retry status, occurrence counts, timestamps, or incident numbers; the app shows those separately.',
  'Never suggest sharing passwords or keys, deleting data, or turning off security.',
  'Do not copy long raw error text, IDs, URLs, tokens, email addresses, or payload data.',
].join(' ');

function toContext(input: AiSummaryInput): ExplanationContext {
  return {
    sourcePlatform: input.sourcePlatform,
    workflowName: input.workflowName,
    incidentType: input.incidentType,
    errorCategory: input.errorCategory,
    failedStep: input.failedStep ?? null,
    sanitizedDiagnosticError: input.sanitizedDiagnosticError,
    delayThresholdSeconds: input.delayThresholdSeconds,
  };
}

/**
 * Deterministic, sanitized explanation used whenever AI is unavailable or its output is invalid.
 */
export function buildFallbackExplanation(input: AiSummaryInput): IncidentExplanation {
  return buildRuleBasedExplanation(toContext(input));
}

/** Backwards-compatible plain-text fallback summary. */
export function buildFallbackSummary(input: AiSummaryInput): string {
  return buildFallbackExplanation(input).whatHappened;
}

/**
 * Builds the strictly sanitized, evidence-bound prompt payload sent to the external AI provider.
 */
export function buildSanitizedAiPrompt(input: AiSummaryInput): string {
  const lines = [
    `Platform: ${platformLabel(input.sourcePlatform)}`,
    `Workflow name: ${cleanText(input.workflowName, 120)}`,
    `Problem type: ${input.incidentType === 'DELAY' ? 'run was slow or did not finish in time' : 'run failed'}`,
    `Failed step: ${input.failedStep ? cleanText(input.failedStep, 80) : 'not reported'}`,
    `Error category: ${input.errorCategory} (${describeErrorCategory(input.errorCategory)})`,
    `Error message: ${
      input.sanitizedDiagnosticError
        ? cleanText(input.sanitizedDiagnosticError, 400)
        : 'none was included in the event'
    }`,
    `Failures recorded so far: ${input.failureCount}`,
  ];
  if (typeof input.durationMs === 'number') {
    lines.push(`Run duration: ${Math.round(input.durationMs / 1000)} seconds`);
  }
  const facts: string[] = [];
  if (input.firstSeenAt) facts.push(`First seen: ${input.firstSeenAt}`);
  if (input.lastSeenAt) facts.push(`Last seen: ${input.lastSeenAt}`);
  if (typeof input.earlierClosedIncidents === 'number') {
    facts.push(`Earlier closed problems of this kind for this automation (last 30 days): ${input.earlierClosedIncidents}`);
  }
  if (input.retryFact) facts.push(`Automatic retry: ${cleanText(input.retryFact, 200)}`);
  if (typeof input.recoveryVerified === 'boolean') {
    facts.push(`Recovery confirmed by a successful run: ${input.recoveryVerified ? 'yes' : 'no'}`);
  }
  if (facts.length > 0) {
    lines.push('', 'Verified context from the monitor (use to understand the situation; do not restate):', ...facts);
  }
  return lines.join('\n');
}

export interface CredentialCheck {
  ok: boolean;
  message: string;
}

export class AiSummaryService {
  private config: AiConfig;
  private readonly logger: Logger;
  private readonly fetchImpl: FetchLike;

  constructor(config: AiConfig, logger: Logger, fetchImpl: FetchLike = globalThis.fetch) {
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
  }

  /** Swaps in new settings (for example a key saved from the dashboard). */
  public useConfig(config: AiConfig): void {
    this.config = config;
  }

  public get currentConfig(): Readonly<AiConfig> {
    return this.config;
  }

  /**
   * Checks a Gemini key and model with a lightweight "get model" call before saving.
   * Never logs or returns the key.
   */
  public async verifyGeminiKey(apiKey: string, model: string): Promise<CredentialCheck> {
    const baseUrl = this.config.endpoint ?? 'https://generativelanguage.googleapis.com/v1beta';
    try {
      const response = await this.fetchImpl(`${baseUrl}/models/${encodeURIComponent(model)}`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(Math.max(this.config.timeoutMs, 8000)),
      });
      if (response.ok) return { ok: true, message: `Gemini accepted the key. Model ${model} is available.` };
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        return { ok: false, message: 'Gemini rejected this API key. Copy it again from Google AI Studio.' };
      }
      if (response.status === 404) {
        return { ok: false, message: `The key works, but the model "${model}" was not found. Check the model name.` };
      }
      return { ok: false, message: `Gemini answered with HTTP ${response.status}. Try again in a minute.` };
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      return { ok: false, message: `Could not reach Gemini (${reason}). Check the internet connection.` };
    }
  }

  public isConfigured(): boolean {
    if (this.config.provider === 'disabled') {
      return false;
    }
    return Boolean(this.config.apiKey && this.config.model);
  }

  /** Non-secret description of the AI configuration for the setup page. */
  public describe(): { provider: string; model: string | null; configured: boolean } {
    return {
      provider: this.config.provider,
      model: this.config.model,
      configured: this.isConfigured(),
    };
  }

  /**
   * Requests a structured plain-language explanation from the configured AI provider,
   * falling back deterministically on missing config, timeout, HTTP error, or invalid output.
   * The result is advisory text only: it never changes incident status, severity, or retries.
   */
  public async summarizeIncident(input: AiSummaryInput): Promise<AiSummaryResult> {
    const fallback = (): AiSummaryResult => {
      const explanation = buildFallbackExplanation(input);
      return { summary: explanation.whatHappened, explanation, status: 'FALLBACK' };
    };

    if (!this.isConfigured()) {
      return fallback();
    }

    const userPrompt = buildSanitizedAiPrompt(input);

    try {
      const rawText =
        this.config.provider === 'gemini'
          ? await this.callGemini(userPrompt)
          : await this.callOpenAiCompatible(userPrompt);

      const explanation =
        typeof rawText === 'string' ? parseAiExplanation(rawText, toContext(input)) : null;

      if (!explanation) {
        // Log only a category for the rejection, never the model's text.
        const reason =
          typeof rawText !== 'string' || rawText.trim().length === 0
            ? 'empty response'
            : findUnsupportedClaim(rawText, toContext(input)) ?? 'missing or invalid fields';
        this.logger.warn('AI provider returned empty or invalid explanation; using fallback', {
          provider: this.config.provider,
          reason,
        });
        return fallback();
      }

      return { summary: explanation.whatHappened, explanation, status: 'GENERATED' };
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn('AI summarization failed; using fallback summary', {
        provider: this.config.provider,
        reason,
      });
      return fallback();
    }
  }

  private async callOpenAiCompatible(userPrompt: string): Promise<string | null> {
    const endpoint =
      this.config.endpoint ?? 'https://api.openai.com/v1/chat/completions';

    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 500,
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`AI provider HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : null;
  }

  private async callGemini(userPrompt: string): Promise<string | null> {
    const baseUrl =
      this.config.endpoint ?? 'https://generativelanguage.googleapis.com/v1beta';
    const url = `${baseUrl}/models/${encodeURIComponent(this.config.model ?? '')}:generateContent`;

    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.config.apiKey ?? '',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 1024,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              whatHappened: { type: 'STRING' },
              impact: { type: 'STRING' },
              nextSteps: { type: 'ARRAY', items: { type: 'STRING' } },
              uncertainty: { type: 'STRING', nullable: true },
            },
            required: ['whatHappened', 'impact', 'nextSteps'],
          },
        },
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`AI provider HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> } }>;
    };
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) {
      return null;
    }
    const text = parts
      .filter((p) => p.thought !== true && typeof p.text === 'string')
      .map((p) => p.text as string)
      .join('');
    return text.length > 0 ? text : null;
  }
}
