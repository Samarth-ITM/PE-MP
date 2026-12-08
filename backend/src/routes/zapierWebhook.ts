import type { Router } from 'express';
import { mapZapierPayloadToExecutionInput } from '../integrations/zapierAdapter.js';
import type { IncidentNotificationService } from '../services/incidentNotificationService.js';
import type { MonitoringService } from '../services/monitoringService.js';
import type { Logger } from '../utils/logger.js';
import { createPlatformWebhookRouter } from './platformWebhook.js';

export interface ZapierWebhookRouterOptions {
  monitoringService: MonitoringService;
  notificationService?: IncidentNotificationService;
  webhookSecret: string | null | undefined;
  logger: Logger;
}

/**
 * Creates the POST /webhooks/zapier endpoint for receiving Zapier execution events.
 */
export function createZapierWebhookRouter({
  monitoringService,
  notificationService,
  webhookSecret,
  logger,
}: ZapierWebhookRouterOptions): Router {
  return createPlatformWebhookRouter({
    platform: 'zapier',
    mapPayload: mapZapierPayloadToExecutionInput,
    monitoringService,
    notificationService,
    webhookSecret,
    logger,
  });
}
