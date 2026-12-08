import { Router, type NextFunction, type Request, type Response } from 'express';
import { BadRequestError } from '../errors/httpErrors.js';
import type { MonitoringService } from '../services/monitoringService.js';
import { platformLinkLabel, platformRunUrl, type LinkSettings } from '../services/links.js';
import type {
  ExecutionStatus,
  IncidentSeverity,
  IncidentStatus,
  SourcePlatform,
  WorkflowHealthStatus,
} from '../types/monitoring.js';

const VALID_PLATFORMS = new Set<string>(['n8n', 'zapier']);
const VALID_HEALTH_STATUSES = new Set<string>(['HEALTHY', 'DEGRADED', 'CRITICAL', 'UNKNOWN']);
const VALID_EXECUTION_STATUSES = new Set<string>(['SUCCESS', 'FAILED', 'RUNNING', 'DELAYED']);
const VALID_INCIDENT_STATUSES = new Set<string>(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']);
const VALID_INCIDENT_SEVERITIES = new Set<string>(['DEGRADED', 'CRITICAL']);

function parsePositiveIntParam(raw: unknown, name: string): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    throw new BadRequestError(`Parameter "${name}" must be a positive integer.`);
  }
  const num = Number(raw.trim());
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new BadRequestError(`Parameter "${name}" must be a positive integer.`);
  }
  return num;
}

function parseOptionalEnum<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
  name: string
): T | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string' || !allowed.has(raw)) {
    throw new BadRequestError(
      `Query parameter "${name}" must be one of: ${Array.from(allowed).join(', ')}.`
    );
  }
  return raw as T;
}

function parseOptionalLimit(raw: unknown): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = parsePositiveIntParam(raw, 'limit');
  if (parsed > 100) {
    throw new BadRequestError('Query parameter "limit" must be <= 100.');
  }
  return parsed;
}

/**
 * Exposes read and incident-control REST endpoints for the frontend dashboard.
 */
export function createApiRouter(monitoringService: MonitoringService, links?: () => LinkSettings): Router {
  const router = Router();

  router.get('/workflows', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const platform = parseOptionalEnum<SourcePlatform>(
        req.query.platform,
        VALID_PLATFORMS,
        'platform'
      );
      const healthStatus = parseOptionalEnum<WorkflowHealthStatus>(
        req.query.healthStatus,
        VALID_HEALTH_STATUSES,
        'healthStatus'
      );
      const workflows = await monitoringService.listWorkflowsWithHealth({ platform, healthStatus });
      res.status(200).json({ workflows });
    } catch (error) {
      next(error);
    }
  });

  router.get('/workflows/:workflowId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workflowId = parsePositiveIntParam(req.params.workflowId, 'workflowId');
      const workflow = await monitoringService.getWorkflowOverviewById(workflowId);
      res.status(200).json({ workflow });
    } catch (error) {
      next(error);
    }
  });

  router.get('/executions', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workflowId =
        req.query.workflowId !== undefined
          ? parsePositiveIntParam(req.query.workflowId, 'workflowId')
          : undefined;
      const platform = parseOptionalEnum<SourcePlatform>(
        req.query.platform,
        VALID_PLATFORMS,
        'platform'
      );
      const status = parseOptionalEnum<ExecutionStatus>(
        req.query.status,
        VALID_EXECUTION_STATUSES,
        'status'
      );
      const limit = parseOptionalLimit(req.query.limit);
      const executions = await monitoringService.listRecentExecutions({
        workflowId,
        platform,
        status,
        limit,
      });
      res.status(200).json({ executions });
    } catch (error) {
      next(error);
    }
  });

  router.get('/incidents', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = parseOptionalEnum<IncidentStatus>(
        req.query.status,
        VALID_INCIDENT_STATUSES,
        'status'
      );
      const severity = parseOptionalEnum<IncidentSeverity>(
        req.query.severity,
        VALID_INCIDENT_SEVERITIES,
        'severity'
      );
      const workflowId =
        req.query.workflowId !== undefined
          ? parsePositiveIntParam(req.query.workflowId, 'workflowId')
          : undefined;
      const limit = parseOptionalLimit(req.query.limit);
      const incidents = await monitoringService.listIncidents({
        status,
        severity,
        workflowId,
        limit,
      });
      res.status(200).json({ incidents });
    } catch (error) {
      next(error);
    }
  });

  router.get('/incidents/:incidentId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const incidentId = parsePositiveIntParam(req.params.incidentId, 'incidentId');
      const details = await monitoringService.getIncidentDetails(incidentId);
      const latestFailed = details.relatedExecutions.find((e) => e.status === 'FAILED') ?? null;
      const runUrl = links
        ? platformRunUrl(links(), details.incident.sourcePlatform, details.incident.externalWorkflowId, latestFailed?.externalExecutionId)
        : null;
      res.status(200).json({
        ...details,
        platformLink: runUrl ? { url: runUrl, label: platformLinkLabel(details.incident.sourcePlatform) } : null,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/incidents/:incidentId/acknowledge',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const incidentId = parsePositiveIntParam(req.params.incidentId, 'incidentId');
        const incident = await monitoringService.acknowledgeIncident(incidentId);
        res.status(200).json({ incident });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/incidents/:incidentId/resolve',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const incidentId = parsePositiveIntParam(req.params.incidentId, 'incidentId');
        let resolutionMethod = 'MANUAL';

        if (req.body !== undefined && req.body !== null) {
          if (typeof req.body !== 'object' || Array.isArray(req.body)) {
            throw new BadRequestError('Request body must be a JSON object.');
          }
          const rawMethod = (req.body as Record<string, unknown>).resolutionMethod;
          if (rawMethod !== undefined) {
            if (typeof rawMethod !== 'string' || rawMethod.trim().length === 0) {
              throw new BadRequestError('Field "resolutionMethod" must be a non-empty string.');
            }
            resolutionMethod = rawMethod.trim();
          }
        }

        const incident = await monitoringService.resolveIncidentManually(incidentId, resolutionMethod);
        res.status(200).json({ incident });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
