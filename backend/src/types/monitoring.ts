export type SourcePlatform = 'n8n' | 'zapier';
export type ExecutionStatus = 'SUCCESS' | 'FAILED' | 'RUNNING' | 'DELAYED';
export type IncidentStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type IncidentSeverity = 'DEGRADED' | 'CRITICAL';
export type IncidentType = 'FAILURE' | 'DELAY';
export type WorkflowHealthStatus = 'HEALTHY' | 'DEGRADED' | 'CRITICAL' | 'UNKNOWN';
export type RetryStateStatus =
  | 'PENDING'
  | 'SCHEDULED'
  | 'DISPATCHED'
  | 'SUCCEEDED'
  | 'EXHAUSTED'
  | 'NON_RETRYABLE'
  | 'NO_CALLBACK'
  | 'CANCELLED';
export type RetryAttemptStatus = 'PENDING' | 'DISPATCHED' | 'FAILED' | 'NO_CALLBACK';

/**
 * Plain-language explanation of an incident. Never the source of truth for workflow name,
 * platform, counts, timestamps, retry state, or recovery state.
 */
export interface IncidentExplanation {
  whatHappened: string;
  impact: string;
  nextSteps: string[];
  uncertainty: string | null;
  /** AI = written by the configured AI model; RULES = deterministic built-in guidance. */
  source: 'AI' | 'RULES';
  /** Set when the AI wrote the description but the next steps came from built-in rules. */
  stepsSource?: 'RULES';
}

export interface WorkflowRecord {
  id: number;
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
  name: string;
  ownerName: string | null;
  notificationDestination: string | null;
  retryCallbackUrl: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionRecord {
  id: number;
  workflowId: number;
  sourcePlatform: SourcePlatform;
  externalExecutionId: string;
  status: ExecutionStatus;
  isDelayed: boolean;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  receivedAt: string;
  sanitizedErrorMessage: string | null;
  errorCategory: string | null;
  failedStep: string | null;
  isRetry: boolean;
  parentExecutionId: number | null;
  retryAttemptNumber: number;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentRecord {
  id: number;
  workflowId: number;
  incidentType: IncidentType;
  errorCategory: string;
  status: IncidentStatus;
  severity: IncidentSeverity | null;
  failureCount: number;
  firstFailureAt: string;
  latestFailureAt: string;
  aiSummary: string | null;
  aiSummaryStatus: string | null;
  aiExplanation: IncidentExplanation | null;
  sanitizedDiagnosticError: string | null;
  failedStep: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolutionMethod: string | null;
  recoveryExecutionId: number | null;
  lastAlertAt: string | null;
  lastAlertSeverity: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RetryStateRecord {
  id: number;
  originalExecutionId: number;
  workflowId: number;
  incidentId: number | null;
  latestExecutionId: number | null;
  isRetryable: boolean;
  attemptCount: number;
  maxAttempts: number;
  status: RetryStateStatus;
  scheduledRetryAt: string | null;
  claimExpiresAt: string | null;
  lastAttemptAt: string | null;
  lastDecisionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RetryAttemptRecord {
  id: number;
  retryStateId: number;
  attemptNumber: number;
  status: RetryAttemptStatus;
  idempotencyKey: string | null;
  callbackStatusCode: number | null;
  sanitizedErrorMessage: string | null;
  dispatchedAt: string;
  completedAt: string | null;
  createdAt: string;
}

export interface RecordExecutionInput {
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
  workflowName: string;
  externalExecutionId: string;
  status: ExecutionStatus;
  startedAt: string;
  completedAt?: string | null;
  durationMs?: number | null;
  errorMessage?: string | null;
  errorCategory?: string | null;
  failedStep?: string | null;
  ownerName?: string | null;
  notificationDestination?: string | null;
  isRetry?: boolean;
  parentExecutionId?: number | null;
  originalExecutionId?: string | null;
  retryAttemptNumber?: number;
}

export interface RecordExecutionResult {
  duplicate: boolean;
  workflow: WorkflowRecord;
  execution: ExecutionRecord;
  failureIncident: IncidentRecord | null;
  failureSeverityEscalated: boolean;
  delayIncident: IncidentRecord | null;
  resolvedIncidents: IncidentRecord[];
  retryState: RetryStateRecord | null;
  retryExhausted: boolean;
}

export interface OverdueEvaluationResult {
  evaluatedAt: string;
  markedDelayedCount: number;
  executions: ExecutionRecord[];
  delayIncidents: IncidentRecord[];
}

export interface WorkflowHealthSummary {
  workflowId: number;
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
  workflowName: string;
  healthStatus: WorkflowHealthStatus;
  successRate: number | null;
  windowSize: number;
  evaluatedExecutions: number;
  successfulExecutions: number;
  latestExecutionStatus: ExecutionStatus | null;
  latestExecutionDelayed: boolean | null;
  latestExecutionAt: string | null;
  activeCriticalIncidents: number;
  activeDegradedIncidents: number;
}

export interface WorkflowOverviewItem extends WorkflowHealthSummary {
  ownerName: string | null;
  isActive: boolean;
  hasNotificationDestination: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionHistoryItem extends ExecutionRecord {
  workflowName: string;
  externalWorkflowId: string;
}

export interface IncidentListItem extends IncidentRecord {
  workflowName: string;
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
}

export interface AlertAttemptView {
  id: number;
  incidentId: number;
  workflowId: number;
  channel: string;
  maskedDestination: string | null;
  triggerReason: string;
  deliveryStatus: string;
  sanitizedErrorMessage: string | null;
  attemptedAt: string;
  deliveredAt: string | null;
}

export interface IncidentDetailsView {
  incident: IncidentListItem;
  relatedExecutions: Array<ExecutionHistoryItem & { associationType: string }>;
  retryState: RetryStateRecord | null;
  retryAttempts: RetryAttemptRecord[];
  alertAttempts: AlertAttemptView[];
}
