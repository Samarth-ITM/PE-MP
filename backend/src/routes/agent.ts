import { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../errors/httpErrors.js';
import { buildAgentIssue, combineAgentIssues } from '../services/agentBrief.js';
import type { AuthService } from '../services/authService.js';
import type { LinkSettings } from '../services/links.js';
import type { MonitoringService } from '../services/monitoringService.js';

export interface AgentRouterDeps {
  monitoringService: MonitoringService;
  links: () => LinkSettings & { timeZone: string };
  auth?: AuthService;
}

/**
 * Read-only access for AI agents: open problems as JSON or Markdown, ready to paste into
 * (or be fetched by) an agent. Content comes from stored, sanitized data only.
 */
export function createAgentRouter({ monitoringService, links, auth }: AgentRouterDeps): Router {
  const router = Router();

  const openIssues = () => {
    const settings = links();
    return monitoringService
      .listIncidents({ limit: 100 })
      .filter((i) => i.status !== 'RESOLVED')
      .map((i) => buildAgentIssue(monitoringService.getIncidentDetails(i.id), settings, settings.timeZone));
  };
  const one = (raw: string) => {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'BAD_REQUEST', 'Problem id must be a positive number.');
    const settings = links();
    return buildAgentIssue(monitoringService.getIncidentDetails(id), settings, settings.timeZone);
  };
  const markdown = (res: Response, text: string) => {
    res.type('text/markdown; charset=utf-8').send(text);
  };

  router.get('/issues', (_req, res, next) => {
    try {
      res.json({ issues: openIssues() });
    } catch (error) {
      next(error);
    }
  });
  router.get('/issues.md', (_req, res, next) => {
    try {
      markdown(res, combineAgentIssues(openIssues()));
    } catch (error) {
      next(error);
    }
  });
  router.get('/issues/:id.md', (req, res, next) => {
    try {
      markdown(res, one(req.params.id).markdown);
    } catch (error) {
      next(error);
    }
  });
  router.get('/issues/:id', (req, res, next) => {
    try {
      res.json(one(req.params.id));
    } catch (error) {
      next(error);
    }
  });

  // Managing tokens needs a signed-in person, never an agent token.
  const person = (req: Request): number => {
    if (!auth || !req.user || req.viaAgentToken) throw new HttpError(401, 'UNAUTHORIZED', 'Sign in to manage agent tokens.');
    return req.user.id;
  };
  router.get('/tokens', (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ tokens: auth!.listAgentTokens(person(req)) });
    } catch (error) {
      next(error);
    }
  });
  router.post('/tokens', (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = person(req);
      const label = typeof req.body?.label === 'string' ? req.body.label.slice(0, 60) : 'AI agent';
      const { token, record } = auth!.createAgentToken(userId, label);
      // The token is returned exactly once.
      res.status(201).json({ token, record });
    } catch (error) {
      next(error);
    }
  });
  router.delete('/tokens/:id', (req: Request, res: Response, next: NextFunction) => {
    try {
      const ok = auth!.revokeAgentToken(person(req), Number(req.params.id));
      if (!ok) throw new HttpError(404, 'NOT_FOUND', 'Token not found.');
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
