import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../errors/httpErrors.js';
import type { FetchLike } from '../services/aiSummaryService.js';
import type { IncidentNotificationService } from '../services/incidentNotificationService.js';
import type { MonitoringService } from '../services/monitoringService.js';
import type { SourcePlatform } from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';

/**
 * Presentation helpers: "Give sample error" and "Fix the sample error".
 *
 * n8n: when an n8n address is configured, the sample runs go through the real demo workflow in
 * n8n Cloud (webhook path below, shipped in deliverables/workflows), so they also appear in n8n's
 * run history. If n8n cannot be reached, the same runs are recorded here directly instead.
 * Zapier: recorded directly, exactly as if a Zap had reported them.
 *
 * Either way they pass through the normal pipeline (redaction, the 3-failures rule, Gemini summary,
 * Telegram alert, automatic close on a successful run). Only the owner can use these (POST /api).
 */
export const DEMO_N8N_WEBHOOK_PATH = 'demo-reliability-monitor';
export const SAMPLE_FAILURES = 3;

// Contains a fake key and email on purpose: the dashboard and Telegram show them as [REDACTED].
const SAMPLE_ERRORS: Record<SourcePlatform, string> = {
  n8n: 'HTTP 503 from Billing API (sample error) api_key=sk_sample_7Hq2Lw9Xr4 owner=billing.lead@example.com',
  zapier: 'HTTP 503 from CRM API (sample error) token=sk_sample_Zp4Mn8Qe2 contact=sales.head@example.com',
};

export const SAMPLE_WORKFLOWS: Record<SourcePlatform, { id: string; name: string; step: string }> = {
  n8n: { id: 'sample-invoice-sync', name: 'Sample - Invoice Sync (n8n)', step: 'Send invoice to Billing API' },
  zapier: { id: 'sample-lead-to-crm', name: 'Sample - New Lead to CRM (Zapier)', step: 'Create contact in CRM' },
};

export interface DemoRouterDeps {
  monitoringService: MonitoringService;
  notificationService: IncidentNotificationService;
  n8nBaseUrl: () => string | null;
  fetchImpl?: FetchLike;
  logger: Logger;
}

type Via = 'n8n-cloud' | 'built-in';

export function createDemoRouter(deps: DemoRouterDeps): Router {
  const router = Router();
  const doFetch = deps.fetchImpl ?? globalThis.fetch;

  const platformOf = (raw: string): SourcePlatform => {
    if (raw === 'n8n' || raw === 'zapier') return raw;
    throw new HttpError(404, 'NOT_FOUND', 'Unknown platform. Use n8n or zapier.');
  };

  /** Sends one request to the n8n demo workflow; false when n8n is not set up or not reachable. */
  const viaN8n = async (body: Record<string, string>): Promise<boolean> => {
    const base = deps.n8nBaseUrl();
    if (!base) return false;
    try {
      const res = await doFetch(`${base}/webhook/${DEMO_N8N_WEBHOOK_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  };

  /** Records one sample run directly, then sends any alert, exactly like a webhook delivery. */
  const record = async (platform: SourcePlatform, ok: boolean, n: number) => {
    const wf = SAMPLE_WORKFLOWS[platform];
    const now = new Date();
    const result = await deps.monitoringService.recordAndEvaluateExecution({
      sourcePlatform: platform,
      externalWorkflowId: wf.id,
      workflowName: wf.name,
      // Unique even when a fix and the next sample error land in the same millisecond.
      externalExecutionId: `sample-${now.getTime()}-${n}-${randomUUID().slice(0, 8)}`,
      status: ok ? 'SUCCESS' : 'FAILED',
      startedAt: new Date(now.getTime() - 1200).toISOString(),
      completedAt: now.toISOString(),
      durationMs: 1200,
      errorMessage: ok ? null : SAMPLE_ERRORS[platform],
      failedStep: ok ? null : wf.step,
    });
    await deps.notificationService.handleExecutionResult(result);
    return result;
  };

  const hasOpenSample = async (platform: SourcePlatform) =>
    (await deps.monitoringService.listIncidentsForWorkflow(platform, SAMPLE_WORKFLOWS[platform].id)).some(
      (i) => i.status !== 'RESOLVED'
    );

  router.post('/:platform/break', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const platform = platformOf(String(req.params.platform));
      if (platform === 'n8n') {
        let sent = 0;
        for (let n = 1; n <= SAMPLE_FAILURES; n += 1) {
          if (!(await viaN8n({ mode: 'fail', errorMessage: SAMPLE_ERRORS.n8n }))) break;
          sent += 1;
        }
        if (sent === SAMPLE_FAILURES) {
          res.json({ ok: true, via: 'n8n-cloud' satisfies Via, failures: sent });
          return;
        }
        if (sent > 0) deps.logger.warn('n8n demo stopped answering part-way; recording the rest here', { sent });
      }
      let incidentId: number | null = null;
      for (let n = 1; n <= SAMPLE_FAILURES; n += 1) {
        const result = await record(platform, false, n);
        incidentId = result.failureIncident?.id ?? incidentId;
      }
      res.json({ ok: true, via: 'built-in' satisfies Via, failures: SAMPLE_FAILURES, incidentId });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:platform/fix', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const platform = platformOf(String(req.params.platform));
      let via: Via = 'built-in';
      const resolved: number[] = [];
      if (platform === 'n8n' && (await viaN8n({ mode: 'ok' }))) via = 'n8n-cloud';
      // Close a sample problem recorded here (Zapier, or n8n when n8n Cloud was not reachable).
      if (via === 'built-in' || (await hasOpenSample(platform))) {
        const result = await record(platform, true, 1);
        resolved.push(...result.resolvedIncidents.map((i) => i.id));
      }
      res.json({ ok: true, via, resolvedIncidentIds: resolved });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
