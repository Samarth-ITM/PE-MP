export type SourcePlatform = 'n8n' | 'zapier';
export type ExecutionStatus = 'SUCCESS' | 'FAILED' | 'RUNNING' | 'DELAYED';
export type IncidentStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type IncidentSeverity = 'DEGRADED' | 'CRITICAL';
export type IncidentType = 'FAILURE' | 'DELAY';
export type WorkflowHealthStatus = 'HEALTHY' | 'DEGRADED' | 'CRITICAL' | 'UNKNOWN';

export interface IncidentExplanation {
  whatHappened: string;
  impact: string;
  nextSteps: string[];
  uncertainty: string | null;
  /** AI = written by the configured AI model; RULES = built-in guidance. */
  source: 'AI' | 'RULES';
  stepsSource?: 'RULES';
}

export interface WorkflowOverviewItem {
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
  ownerName: string | null;
  isActive: boolean;
  hasNotificationDestination: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionHistoryItem {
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
  failedStep?: string | null;
  isRetry: boolean;
  parentExecutionId: number | null;
  retryAttemptNumber: number;
  createdAt: string;
  updatedAt: string;
  workflowName: string;
  externalWorkflowId: string;
}

export interface IncidentListItem {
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
  aiExplanation?: IncidentExplanation | null;
  sanitizedDiagnosticError: string | null;
  failedStep?: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolutionMethod: string | null;
  recoveryExecutionId: number | null;
  lastAlertAt: string | null;
  lastAlertSeverity: string | null;
  createdAt: string;
  updatedAt: string;
  workflowName: string;
  sourcePlatform: SourcePlatform;
  externalWorkflowId: string;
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
  status: string;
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
  status: string;
  idempotencyKey: string | null;
  callbackStatusCode: number | null;
  sanitizedErrorMessage: string | null;
  dispatchedAt: string;
  completedAt: string | null;
  createdAt: string;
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
  /** Link to the failed run in n8n, or to Zap runs in Zapier (when known). */
  platformLink?: { url: string; label: string } | null;
}

export type KeySource = 'dashboard' | 'env' | 'none';

export interface SetupStatus {
  ai: { provider: string; model: string | null; configured: boolean; keySource?: KeySource };
  /** True when keys can be saved from the dashboard (bring your own key). */
  keysEditable?: boolean;
  /** Where the server runs. Hosted servers are configured in the host's settings, not backend/.env. */
  hosting?: { hosted: boolean; settingsPlace: string | null; webhookBaseUrl: string | null };
  telegram: {
    tokenSource?: KeySource;
    chatSource?: KeySource;
    botTokenConfigured: boolean;
    defaultChatConfigured: boolean;
    ready: boolean;
    timeZone: string;
    dashboardLinkConfigured: boolean;
  };
  n8n: { secretConfigured: boolean; eventsReceived: number; lastEventAt: string | null };
  zapier: { secretConfigured: boolean; eventsReceived: number; lastEventAt: string | null };
  retries: {
    n8nCallbackConfigured: boolean;
    zapierCallbackConfigured: boolean;
    workflowCallbackCount: number;
    n8nWorkflowCallbackCount?: number;
    zapierWorkflowCallbackCount?: number;
  };
}

export interface SetupTestResult {
  ok: boolean;
  message: string;
  sample?: IncidentExplanation;
}

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  createdAt: string;
}

export interface AuthStatus {
  user: AuthUser | null;
  needsFirstAccount: boolean;
  signupOpen: boolean;
  isOwner?: boolean;
  /** True on a fresh hosted instance: the first account needs OWNER_SETUP_CODE. */
  setupCodeRequired?: boolean;
}

export interface AgentToken {
  id: number;
  label: string;
  hint: string;
  lastUsedAt: string | null;
  createdAt: string;
}
