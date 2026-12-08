import { Router, type NextFunction, type Request, type Response } from 'express';
import { createWebhookAuthMiddleware } from '../middleware/webhookAuth.js';
import type { IncidentNotificationService } from '../services/incidentNotificationService.js';
import type { MonitoringService } from '../services/monitoringService.js';
import type { RecordExecutionInput, SourcePlatform } from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';

export interface PlatformWebhookRouterOptions {
  platform: SourcePlatform;
  mapPayload: (payload: unknown) => RecordExecutionInput;
  monitoringService: MonitoringService;
  notificationService?: IncidentNotificationService;
  webhookSecret: string | null | undefined;
  logger: Logger;
}

/**
 * Creates a shared authenticated POST webhook router for an automation platform.
 */
export function createPlatformWebhookRouter({
  platform,
  mapPayload,
  monitoringService,
  notificationService,
  webhookSecret,
  logger,
}: PlatformWebhookRouterOptions): Router {
  const router = Router();
  const authMiddleware = createWebhookAuthMiddleware(webhookSecret, platform, logger);

  router.post('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const executionInput = mapPayload(req.body);
      const result = await monitoringService.recordAndEvaluateExecution(executionInput);

      if (notificationService && !result.duplicate) {
        await notificationService.handleExecutionResult(result);
      }

      logger.info(`Processed ${platform} webhook execution`, {
        externalWorkflowId: result.workflow.externalWorkflowId,
        externalExecutionId: result.execution.externalExecutionId,
        status: result.execution.status,
        isDelayed: result.execution.isDelayed,
        duplicate: result.duplicate,
      });

      const statusCode = result.duplicate ? 200 : 201;
      res.status(statusCode).json({
        accepted: true,
        duplicate: result.duplicate,
        sourcePlatform: platform,
        workflowId: result.workflow.id,
        externalWorkflowId: result.workflow.externalWorkflowId,
        executionId: result.execution.id,
        externalExecutionId: result.execution.externalExecutionId,
        status: result.execution.status,
        isDelayed: result.execution.isDelayed,
        failureIncidentId: result.failureIncident?.id ?? null,
        failureIncidentSeverity: result.failureIncident?.severity ?? null,
        delayIncidentId: result.delayIncident?.id ?? null,
        resolvedIncidentIds: result.resolvedIncidents.map((inc) => inc.id),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
