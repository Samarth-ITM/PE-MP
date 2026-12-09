import type {
  ExecutionHistoryItem,
  IncidentDetailsView,
  IncidentListItem,
  SetupStatus,
  SetupTestResult,
  WorkflowOverviewItem,
  AuthStatus,
  AuthUser,
  AgentToken,
} from '../types/api.ts';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the monitor server. Check that the backend is running, then try again.'
    );
  }
  const text = await response.text();
  let parsed: unknown = null;

  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiError(
        response.status,
        'INVALID_RESPONSE',
        response.ok
          ? 'The server sent a response the dashboard could not read.'
          : `The monitor server is not responding (HTTP ${response.status}). Check that the backend is running, then try again.`
      );
    }
  }

  if (!response.ok) {
    const errObj =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? (parsed as { error?: { code?: string; message?: string } }).error
        : undefined;
    throw new ApiError(
      response.status,
      errObj?.code ?? `HTTP_${response.status}`,
      errObj?.message ??
        (response.status >= 500
          ? // No error body: usually the dev proxy or a reverse proxy cannot reach the backend.
            `The monitor server is not responding (HTTP ${response.status}). Check that the backend is running, then try again.`
          : `The server refused the request (HTTP ${response.status}).`)
    );
  }

  return parsed as T;
}

export type DemoPlatform = 'n8n' | 'zapier';
export interface DemoResult {
  ok: boolean;
  via: 'n8n-cloud' | 'built-in';
  incidentId?: number | null;
  resolvedIncidentIds: number[];
}

export interface MonitorApi {
  listWorkflows(signal?: AbortSignal): Promise<WorkflowOverviewItem[]>;
  getWorkflow(workflowId: number, signal?: AbortSignal): Promise<WorkflowOverviewItem>;
  listExecutions(workflowId?: number, signal?: AbortSignal): Promise<ExecutionHistoryItem[]>;
  listIncidents(signal?: AbortSignal): Promise<IncidentListItem[]>;
  getIncidentDetails(incidentId: number, signal?: AbortSignal): Promise<IncidentDetailsView>;
  acknowledgeIncident(incidentId: number): Promise<IncidentListItem>;
  resolveIncident(incidentId: number, resolutionMethod?: string): Promise<IncidentListItem>;
  getSetupStatus(signal?: AbortSignal): Promise<SetupStatus>;
  testTelegram(): Promise<SetupTestResult>;
  demoBreak(platform: DemoPlatform): Promise<DemoResult>;
  demoFix(platform: DemoPlatform): Promise<DemoResult>;
  testAi(): Promise<SetupTestResult>;
  saveGeminiKey(input: { apiKey?: string; model?: string }): Promise<SetupTestResult>;
  saveTelegramKeys(input: { botToken?: string; chatId?: string }): Promise<SetupTestResult>;
  removeKeys(group: 'gemini' | 'telegram'): Promise<SetupTestResult>;
  authStatus(signal?: AbortSignal): Promise<AuthStatus>;
  login(input: { email: string; password: string }): Promise<{ user: AuthUser }>;
  signup(input: { name: string; email: string; password: string; setupCode?: string }): Promise<{ user: AuthUser }>;
  logout(): Promise<void>;
  /** Markdown brief for one problem (or all open problems) to paste into an AI agent. */
  getAgentBrief(incidentId?: number): Promise<string>;
  listAgentTokens(): Promise<AgentToken[]>;
  createAgentToken(label: string): Promise<{ token: string; record: AgentToken }>;
  revokeAgentToken(id: number): Promise<void>;
}

const jsonPost = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

async function requestText(url: string): Promise<string> {
  const response = await fetch(url).catch(() => {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the monitor server. Check that the backend is running, then try again.');
  });
  if (!response.ok) {
    throw new ApiError(response.status, `HTTP_${response.status}`, response.status === 401 ? 'Sign in to use the monitor.' : `Could not load the brief (HTTP ${response.status}).`);
  }
  return response.text();
}

export const monitorApi: MonitorApi = {
  async listWorkflows(signal?: AbortSignal): Promise<WorkflowOverviewItem[]> {
    const data = await requestJson<{ workflows: WorkflowOverviewItem[] }>('/api/workflows', {
      signal,
    });
    return data.workflows;
  },

  async getWorkflow(workflowId: number, signal?: AbortSignal): Promise<WorkflowOverviewItem> {
    const data = await requestJson<{ workflow: WorkflowOverviewItem }>(
      `/api/workflows/${workflowId}`,
      { signal }
    );
    return data.workflow;
  },

  async listExecutions(
    workflowId?: number,
    signal?: AbortSignal
  ): Promise<ExecutionHistoryItem[]> {
    const query = workflowId !== undefined ? `?workflowId=${workflowId}` : '';
    const data = await requestJson<{ executions: ExecutionHistoryItem[] }>(
      `/api/executions${query}`,
      { signal }
    );
    return data.executions;
  },

  async listIncidents(signal?: AbortSignal): Promise<IncidentListItem[]> {
    const data = await requestJson<{ incidents: IncidentListItem[] }>('/api/incidents', {
      signal,
    });
    return data.incidents;
  },

  async getIncidentDetails(
    incidentId: number,
    signal?: AbortSignal
  ): Promise<IncidentDetailsView> {
    return requestJson<IncidentDetailsView>(`/api/incidents/${incidentId}`, { signal });
  },

  async acknowledgeIncident(incidentId: number): Promise<IncidentListItem> {
    const data = await requestJson<{ incident: IncidentListItem }>(
      `/api/incidents/${incidentId}/acknowledge`,
      { method: 'POST' }
    );
    return data.incident;
  },

  async resolveIncident(
    incidentId: number,
    resolutionMethod?: string
  ): Promise<IncidentListItem> {
    const body =
      resolutionMethod && resolutionMethod.trim().length > 0
        ? JSON.stringify({ resolutionMethod: resolutionMethod.trim() })
        : undefined;
    const data = await requestJson<{ incident: IncidentListItem }>(
      `/api/incidents/${incidentId}/resolve`,
      {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body,
      }
    );
    return data.incident;
  },

  async getSetupStatus(signal?: AbortSignal): Promise<SetupStatus> {
    return requestJson<SetupStatus>('/api/setup/status', { signal });
  },

  async testTelegram(): Promise<SetupTestResult> {
    return requestJson<SetupTestResult>('/api/setup/test-telegram', { method: 'POST' });
  },

  async demoBreak(platform: DemoPlatform): Promise<DemoResult> {
    const res = await requestJson<DemoResult>(`/api/demo/${platform}/break`, { method: 'POST' });
    return { ...res, resolvedIncidentIds: res.resolvedIncidentIds ?? [] };
  },

  async demoFix(platform: DemoPlatform): Promise<DemoResult> {
    const res = await requestJson<DemoResult>(`/api/demo/${platform}/fix`, { method: 'POST' });
    return { ...res, resolvedIncidentIds: res.resolvedIncidentIds ?? [] };
  },

  async testAi(): Promise<SetupTestResult> {
    return requestJson<SetupTestResult>('/api/setup/test-ai', { method: 'POST' });
  },

  async saveGeminiKey(input: { apiKey?: string; model?: string }): Promise<SetupTestResult> {
    return requestJson<SetupTestResult>('/api/setup/keys/gemini', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  },

  async saveTelegramKeys(input: { botToken?: string; chatId?: string }): Promise<SetupTestResult> {
    return requestJson<SetupTestResult>('/api/setup/keys/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  },

  async removeKeys(group: 'gemini' | 'telegram'): Promise<SetupTestResult> {
    return requestJson<SetupTestResult>(`/api/setup/keys/${group}`, { method: 'DELETE' });
  },

  async authStatus(signal?: AbortSignal): Promise<AuthStatus> {
    return requestJson<AuthStatus>('/api/auth/status', { signal });
  },

  async login(input: { email: string; password: string }): Promise<{ user: AuthUser }> {
    return requestJson<{ user: AuthUser }>('/api/auth/login', jsonPost(input));
  },

  async signup(input: { name: string; email: string; password: string; setupCode?: string }): Promise<{ user: AuthUser }> {
    return requestJson<{ user: AuthUser }>('/api/auth/signup', jsonPost(input));
  },

  async logout(): Promise<void> {
    await requestJson('/api/auth/logout', jsonPost({}));
  },

  async getAgentBrief(incidentId?: number): Promise<string> {
    return requestText(incidentId ? `/api/agent/issues/${incidentId}.md` : '/api/agent/issues.md');
  },

  async listAgentTokens(): Promise<AgentToken[]> {
    return (await requestJson<{ tokens: AgentToken[] }>('/api/agent/tokens')).tokens;
  },

  async createAgentToken(label: string): Promise<{ token: string; record: AgentToken }> {
    return requestJson<{ token: string; record: AgentToken }>('/api/agent/tokens', jsonPost({ label }));
  },

  async revokeAgentToken(id: number): Promise<void> {
    await requestJson(`/api/agent/tokens/${id}`, { method: 'DELETE' });
  },
};
