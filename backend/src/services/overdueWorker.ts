import type { OverdueEvaluationResult } from '../types/monitoring.js';
import type { Logger } from '../utils/logger.js';
import type {
  IncidentNotificationService,
  NotificationProcessingResult,
} from './incidentNotificationService.js';
import type { MonitoringService } from './monitoringService.js';

export interface OverdueWorkerOptions {
  monitoringService: MonitoringService;
  notificationService?: IncidentNotificationService;
  pollIntervalMs: number;
  logger: Logger;
}

export interface OverdueRunResult {
  skipped: boolean;
  evaluation: OverdueEvaluationResult | null;
  notifications: NotificationProcessingResult | null;
}

/**
 * Periodic worker that evaluates overdue RUNNING executions and dispatches deduplicated delay alerts.
 */
export class OverdueEvaluationWorker {
  private readonly monitoringService: MonitoringService;
  private readonly notificationService?: IncidentNotificationService;
  private readonly pollIntervalMs: number;
  private readonly logger: Logger;

  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<OverdueRunResult> | null = null;

  constructor(options: OverdueWorkerOptions) {
    this.monitoringService = options.monitoringService;
    this.notificationService = options.notificationService;
    this.pollIntervalMs = options.pollIntervalMs;
    this.logger = options.logger;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public start(): void {
    if (this.timer !== null) {
      return;
    }

    this.timer = setInterval(() => {
      void this.processOverdueExecutions().catch((error) => {
        this.logger.error('Overdue execution worker tick failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  public async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight !== null) {
      await this.inFlight;
    }
  }

  public async processOverdueExecutions(
    referenceTime: Date = new Date()
  ): Promise<OverdueRunResult> {
    if (this.inFlight !== null) {
      return {
        skipped: true,
        evaluation: null,
        notifications: null,
      };
    }

    const task = this.runOnce(referenceTime).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  private async runOnce(referenceTime: Date): Promise<OverdueRunResult> {
    const evaluation = await this.monitoringService.evaluateOverdueRunningExecutions(referenceTime);
    let notifications: NotificationProcessingResult | null = null;

    if (evaluation.markedDelayedCount > 0 && this.notificationService) {
      notifications = await this.notificationService.handleOverdueEvaluation(
        evaluation,
        referenceTime
      );
    }

    return {
      skipped: false,
      evaluation,
      notifications,
    };
  }
}
