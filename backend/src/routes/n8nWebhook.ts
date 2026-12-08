import type { Router } from 'express';
import { mapN8nPayloadToExecutionInput } from '../integrations/n8nAdapter.js';
import type { IncidentNotificationService } from '../services/incidentNotificationService.js';
import type { MonitoringService } from '../services/monitoringService.js';
import type { Logger } from '../utils/logger.js';
import { createPlatformWebhookRouter } from './platformWebhook.js';

export interface N8nWebhookRouterOptions {
  monitoringService: MonitoringService;
  notificationService?: IncidentNotificationService;
  webhookSecret: string | null | undefined;
  logger: Logger;
}

/**
 * Creates the POST /webhooks/n8n endpoint for receiving n8n execution events.
 */
export function createN8nWebhookRouter({
  monitoringService,
  notificationService,
  webhookSecret,
  logger,
}: N8nWebhookRouterOptions): Router {
  return createPlatformWebhookRouter({
    platform: 'n8n',
    mapPayload: mapN8nPayloadToExecutionInput,
    monitoringService,
    notificationService,
    webhookSecret,
    logger,
  });
}
