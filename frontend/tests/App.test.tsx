import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { ApiError, type MonitorApi } from '../src/api/client.ts';
import type {
  ExecutionHistoryItem,
  IncidentDetailsView,
  IncidentListItem,
  SetupStatus,
  WorkflowOverviewItem,
} from '../src/types/api.ts';

function makeWorkflow(overrides: Partial<WorkflowOverviewItem> = {}): WorkflowOverviewItem {
  return {
    workflowId: 1,
    sourcePlatform: 'n8n',
    externalWorkflowId: 'wf-internal-1',
    workflowName: 'Attendance Sync',
    healthStatus: 'CRITICAL',
    successRate: 85,
    windowSize: 20,
    evaluatedExecutions: 20,
    successfulExecutions: 17,
    latestExecutionStatus: 'FAILED',
    latestExecutionDelayed: false,
    latestExecutionAt: '2026-01-01T10:00:00.000Z',
    activeCriticalIncidents: 1,
    activeDegradedIncidents: 0,
    ownerName: 'ops',
    isActive: true,
    hasNotificationDestination: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeIncident(overrides: Partial<IncidentListItem> = {}): IncidentListItem {
  return {
    id: 10,
    workflowId: 1,
    incidentType: 'FAILURE',
    errorCategory: 'http_503',
    status: 'OPEN',
    severity: 'CRITICAL',
    failureCount: 3,
    firstFailureAt: '2026-01-01T09:50:00.000Z',
    latestFailureAt: '2026-01-01T10:00:00.000Z',
    aiSummary: 'The billing API was temporarily unavailable (HTTP 503).',
    aiSummaryStatus: 'GENERATED',
    aiExplanation: {
      whatHappened: 'The billing API was temporarily unavailable (HTTP 503).',
      impact: 'Invoices from these runs may not have been sent.',
      nextSteps: ['Check the billing service status page.', 'Re-run the "Call Billing API" step in n8n.'],
      uncertainty: null,
      source: 'AI',
    },
    sanitizedDiagnosticError: 'HTTP 503 with token=[REDACTED]',
    failedStep: 'Call Billing API',
    acknowledgedAt: null,
    resolvedAt: null,
    resolutionMethod: null,
    recoveryExecutionId: null,
    lastAlertAt: '2026-01-01T10:00:01.000Z',
    lastAlertSeverity: 'CRITICAL',
    createdAt: '2026-01-01T09:50:00.000Z',
    updatedAt: '2026-01-01T10:00:01.000Z',
    workflowName: 'Attendance Sync',
    sourcePlatform: 'n8n',
    externalWorkflowId: 'wf-internal-1',
    ...overrides,
  };
}

function makeExecution(overrides: Partial<ExecutionHistoryItem> = {}): ExecutionHistoryItem {
  return {
    id: 101,
    workflowId: 1,
    sourcePlatform: 'n8n',
    externalExecutionId: 'exec-101',
    status: 'FAILED',
    isDelayed: false,
    startedAt: '2026-01-01T10:00:00.000Z',
    completedAt: '2026-01-01T10:00:04.000Z',
    durationMs: 4000,
    receivedAt: '2026-01-01T10:00:05.000Z',
    sanitizedErrorMessage: 'HTTP 503 with token=[REDACTED]',
    errorCategory: 'http_503',
    failedStep: 'Call Billing API',
    isRetry: false,
    parentExecutionId: null,
    retryAttemptNumber: 0,
    createdAt: '2026-01-01T10:00:05.000Z',
    updatedAt: '2026-01-01T10:00:05.000Z',
    workflowName: 'Attendance Sync',
    externalWorkflowId: 'wf-internal-1',
    ...overrides,
  };
}

function makeDetails(overrides: Partial<IncidentDetailsView> = {}): IncidentDetailsView {
  return {
    incident: makeIncident(),
    relatedExecutions: [{ ...makeExecution(), associationType: 'FAILURE' }],
    retryState: {
      id: 1,
      originalExecutionId: 101,
      workflowId: 1,
      incidentId: 10,
      latestExecutionId: 101,
      isRetryable: true,
      attemptCount: 1,
      maxAttempts: 2,
      status: 'DISPATCHED',
      scheduledRetryAt: null,
      claimExpiresAt: null,
      lastAttemptAt: '2026-01-01T10:00:30.000Z',
      lastDecisionReason: 'Retry dispatched.',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:30.000Z',
    },
    retryAttempts: [
      {
        id: 1,
        retryStateId: 1,
        attemptNumber: 1,
        status: 'DISPATCHED',
        idempotencyKey: 'k',
        callbackStatusCode: 202,
        sanitizedErrorMessage: null,
        dispatchedAt: '2026-01-01T10:00:30.000Z',
        completedAt: '2026-01-01T10:00:31.000Z',
        createdAt: '2026-01-01T10:00:30.000Z',
      },
    ],
    alertAttempts: [
      {
        id: 1,
        incidentId: 10,
        workflowId: 1,
        channel: 'telegram',
        maskedDestination: '***4321',
        triggerReason: 'critical_incident',
        deliveryStatus: 'SENT',
        sanitizedErrorMessage: null,
        attemptedAt: '2026-01-01T10:00:01.000Z',
        deliveredAt: '2026-01-01T10:00:02.000Z',
      },
    ],
    ...overrides,
  };
}

function makeSetup(overrides: Partial<SetupStatus> = {}): SetupStatus {
  return {
    ai: { provider: 'gemini', model: 'gemini-test', configured: true },
    telegram: {
      botTokenConfigured: true,
      defaultChatConfigured: true,
      ready: true,
      timeZone: 'UTC',
      dashboardLinkConfigured: false,
    },
    n8n: { secretConfigured: true, eventsReceived: 4, lastEventAt: '2026-01-01T10:00:05.000Z' },
    zapier: { secretConfigured: false, eventsReceived: 0, lastEventAt: null },
    retries: { n8nCallbackConfigured: false, zapierCallbackConfigured: false, workflowCallbackCount: 0 },
    ...overrides,
  };
}

function createMockApi(overrides: Partial<MonitorApi> = {}): MonitorApi {
  return {
    listWorkflows: vi.fn().mockResolvedValue([]),
    getWorkflow: vi.fn().mockResolvedValue(makeWorkflow()),
    listExecutions: vi.fn().mockResolvedValue([]),
    listIncidents: vi.fn().mockResolvedValue([]),
    getIncidentDetails: vi.fn().mockResolvedValue(makeDetails()),
    acknowledgeIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'ACKNOWLEDGED' })),
    resolveIncident: vi.fn().mockResolvedValue(makeIncident({ status: 'RESOLVED' })),
    getSetupStatus: vi.fn().mockResolvedValue(makeSetup()),
    testTelegram: vi.fn().mockResolvedValue({ ok: true, message: 'Test message sent. Check your Telegram chat.' }),
    testAi: vi.fn().mockResolvedValue({ ok: true, message: 'The AI model answered with a valid explanation.' }),
    saveGeminiKey: vi.fn().mockResolvedValue({ ok: true, message: 'Gemini accepted the key. Saved.' }),
    saveTelegramKeys: vi.fn().mockResolvedValue({ ok: true, message: 'Connected to @monitor_bot. Saved.' }),
    removeKeys: vi.fn().mockResolvedValue({ ok: true, message: 'Removed.' }),
    authStatus: vi.fn().mockResolvedValue({
      user: { id: 1, name: 'Sam Owner', email: 'sam@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
      needsFirstAccount: false,
      signupOpen: false,
    }),
    login: vi.fn(),
    signup: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    getAgentBrief: vi.fn().mockResolvedValue('# Problem #10: brief'),
    listAgentTokens: vi.fn().mockResolvedValue([]),
    createAgentToken: vi.fn(),
    revokeAgentToken: vi.fn().mockResolvedValue(undefined),
    demoBreak: vi.fn().mockResolvedValue({ ok: true, via: 'built-in', incidentId: 12, resolvedIncidentIds: [] }),
    demoFix: vi.fn().mockResolvedValue({ ok: true, via: 'built-in', resolvedIncidentIds: [12] }),
    ...overrides,
  };
}

function renderAt(hash: string, api: MonitorApi) {
  window.location.hash = hash;
  return render(<App api={api} refreshIntervalMs={0} />);
}

beforeEach(() => {
  window.location.hash = '';
});

describe('Overview', () => {
  it('live demo: only the owner sees it; sample error and fix call the API and say what to look for', async () => {
    const owner = createMockApi({
      authStatus: vi.fn().mockResolvedValue({
        user: { id: 1, name: 'Sam Owner', email: 'sam@example.com', createdAt: '2026-01-01T00:00:00.000Z' },
        needsFirstAccount: false,
        signupOpen: true,
        isOwner: true,
      }),
    });
    renderAt('#/dashboard', owner);
    const panel = (await screen.findByRole('heading', { name: 'Live demo' })).closest('section') as HTMLElement;
    const [n8nBreak, zapierBreak] = within(panel).getAllByRole('button', { name: 'Give sample error' });
    fireEvent.click(zapierBreak);
    expect(await within(panel).findByText(/problem #12 is open/)).toBeInTheDocument();
    expect(owner.demoBreak).toHaveBeenCalledWith('zapier');
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Fix the sample error' })[0]);
    expect(await within(panel).findByText(/problem #12 closed itself/)).toBeInTheDocument();
    expect(owner.demoFix).toHaveBeenCalledWith('n8n');
    expect(n8nBreak).toBeEnabled();
  });

  it('live demo is hidden from accounts that are not the owner', async () => {
    renderAt('#/dashboard', createMockApi());
    await screen.findByRole('heading', { name: /No automations connected yet|Problems to look at|Connect/ }).catch(() => null);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Live demo' })).not.toBeInTheDocument());
  });

  it('shows a loading state, then helpful empty states pointing to setup', async () => {
    let resolveWorkflows: (v: WorkflowOverviewItem[]) => void = () => {};
    const api = createMockApi({
      listWorkflows: vi.fn().mockReturnValue(new Promise((r) => (resolveWorkflows = r))),
      getSetupStatus: vi.fn().mockResolvedValue(
        makeSetup({
          n8n: { secretConfigured: true, eventsReceived: 0, lastEventAt: null },
          zapier: { secretConfigured: true, eventsReceived: 0, lastEventAt: null },
        })
      ),
    });
    renderAt('#/dashboard', api);
    expect(await screen.findByText('Loading your automations…')).toBeInTheDocument();

    resolveWorkflows([]);
    // First run: a short checklist instead of empty boxes.
    expect(await screen.findByRole('heading', { name: 'Two steps to your first alert' })).toBeInTheDocument();
    expect(screen.getByLabelText('n8n webhook URL')).toHaveTextContent('/webhooks/n8n');
    expect(screen.getByLabelText('Zapier webhook URL')).toHaveTextContent('/webhooks/zapier');
    expect(screen.getByRole('link', { name: 'Open the step-by-step guide' })).toHaveAttribute('href', '#/setup');
  });

  it('warns on the overview when Telegram alerts are off', async () => {
    const api = createMockApi({
      getSetupStatus: vi.fn().mockResolvedValue(
        makeSetup({ telegram: { botTokenConfigured: false, defaultChatConfigured: false, ready: false, timeZone: 'UTC', dashboardLinkConfigured: false } })
      ),
      listWorkflows: vi.fn().mockResolvedValue([makeWorkflow({ healthStatus: 'HEALTHY', activeCriticalIncidents: 0 })]),
    });
    renderAt('#/dashboard', api);
    expect(await screen.findByText('Telegram alerts are off.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add your Telegram keys' })).toHaveAttribute('href', '#/keys');
  });

  it('shows an actionable error state with a working retry', async () => {
    const listWorkflows = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(502, 'HTTP_502', 'The monitor server is not responding (HTTP 502).'))
      .mockResolvedValue([makeWorkflow({ healthStatus: 'HEALTHY', activeCriticalIncidents: 0 })]);
    renderAt('#/dashboard', createMockApi({ listWorkflows }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your automations');
    expect(alert).toHaveTextContent('HTTP 502');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Everything is working' })).toBeInTheDocument();
  });

  it('answers "is everything working?" and names the failing workflow and platform in plain language', async () => {
    const api = createMockApi({
      listWorkflows: vi.fn().mockResolvedValue([
        makeWorkflow(),
        makeWorkflow({
          workflowId: 2,
          sourcePlatform: 'zapier',
          workflowName: 'Lead Router',
          healthStatus: 'HEALTHY',
          activeCriticalIncidents: 0,
          latestExecutionStatus: 'SUCCESS',
        }),
      ]),
      listIncidents: vi.fn().mockResolvedValue([
        makeIncident(),
        makeIncident({ id: 9, status: 'RESOLVED', resolutionMethod: 'AUTOMATIC_RECOVERY', resolvedAt: '2026-01-01T08:00:00.000Z' }),
      ]),
    });
    renderAt('#/dashboard', api);

    expect(await screen.findByRole('heading', { name: '1 automation needs attention' })).toBeInTheDocument();
    const problems = screen.getByRole('region', { name: 'Problems to look at' });
    const card = within(problems).getByRole('listitem');
    expect(card).toHaveTextContent('External service unavailable');
    expect(card).toHaveTextContent('Attendance Sync');
    expect(card).toHaveTextContent('n8n');
    expect(card).toHaveTextContent('Failed 3 times');
    expect(card).toHaveTextContent('High urgency');
    expect(within(card).getByRole('link', { name: 'See what happened' })).toHaveAttribute('href', '#/incidents/10');

    const automations = screen.getByRole('region', { name: 'Your automations' });
    expect(automations).toHaveTextContent('Lead Router');
    expect(automations).toHaveTextContent('Zapier');
    expect(automations).toHaveTextContent('Working normally');
    expect(automations).toHaveTextContent('Failing');

    // Raw status codes and internal IDs are not the main language of the home screen.
    const main = screen.getByRole('main');
    expect(main).not.toHaveTextContent('CRITICAL');
    expect(main).not.toHaveTextContent('DEGRADED');
    expect(main).not.toHaveTextContent('wf-internal-1');
  });
});

describe('Incident details', () => {
  it('answers the seven questions in order and separates AI text, suggestions, retries, and recovery', async () => {
    renderAt('#/incidents/10', createMockApi());

    expect(await screen.findByRole('heading', { name: 'External service unavailable' })).toBeInTheDocument();
    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent)
      .slice(0, 7);
    expect(headings).toEqual([
      'What happened?',
      'Which automation was affected?',
      'Which part failed?',
      'What does this mean for me?',
      'What should I check?',
      'Is the monitor retrying?',
      'Has it been fixed?',
    ]);

    expect(screen.getByText(/Written by AI from the error details/)).toBeInTheDocument();
    expect(screen.getByText(/“Call Billing API”/)).toBeInTheDocument();
    expect(screen.getByText('Check the billing service status page.')).toBeInTheDocument();
    expect(screen.getByText(/The monitor has not made any of these changes/)).toBeInTheDocument();
    expect(screen.getByText('Retry request sent')).toBeInTheDocument();
    expect(screen.getByText(/That does not mean it worked/)).toBeInTheDocument();
    expect(screen.getByText('Not yet.')).toBeInTheDocument();

    // Technical values remain available for support.
    const tech = screen.getByText('Technical details (for support)').closest('details') as HTMLElement;
    expect(tech).toHaveTextContent('OPEN / CRITICAL / FAILURE');
    expect(tech).toHaveTextContent('wf-internal-1');
    expect(tech).toHaveTextContent('token=[REDACTED]');
  });

  it('confirms recovery only from a successful run', async () => {
    const recovered = makeDetails({
      incident: makeIncident({ status: 'RESOLVED', resolutionMethod: 'AUTOMATIC_RECOVERY', resolvedAt: '2026-01-01T10:05:00.000Z' }),
      relatedExecutions: [
        { ...makeExecution({ id: 102, status: 'SUCCESS', sanitizedErrorMessage: null, failedStep: null }), associationType: 'RECOVERY' },
      ],
      retryState: null,
      retryAttempts: [],
    });
    renderAt('#/incidents/10', createMockApi({ getIncidentDetails: vi.fn().mockResolvedValue(recovered) }));
    expect(await screen.findByText('Yes.')).toBeInTheDocument();
    expect(screen.getByText(/A successful run was reported/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close as fixed/ })).not.toBeInTheDocument();
  });

  it('stays understandable without AI or step information', async () => {
    const legacy = makeDetails({
      incident: makeIncident({ aiExplanation: null, aiSummary: null, aiSummaryStatus: 'FALLBACK', failedStep: null, sourcePlatform: 'zapier' }),
      retryState: null,
      retryAttempts: [],
    });
    renderAt('#/incidents/10', createMockApi({ getIncidentDetails: vi.fn().mockResolvedValue(legacy) }));
    expect(await screen.findByText('HTTP 503 with token=[REDACTED]', { selector: '.qa p' })).toBeInTheDocument();
    expect(screen.getByText(/Built-in explanation based on the type of error, not written by AI\./)).toBeInTheDocument();
    expect(screen.getByText(/Gemini was off or did not give a usable answer in time/)).toBeInTheDocument();
    expect(screen.getByText(/Zapier did not say which step failed/)).toBeInTheDocument();
    expect(screen.getByText('No automatic retry')).toBeInTheDocument();
  });

  it('says plainly that Zapier runs cannot be retried by the monitor', async () => {
    const zap = makeDetails({
      incident: makeIncident({ sourcePlatform: 'zapier' }),
      retryState: {
        id: 1, originalExecutionId: 1, workflowId: 1, incidentId: 10, status: 'NO_CALLBACK', attemptCount: 1,
        maxAttempts: 2, scheduledRetryAt: null, lastAttemptAt: null, lastDecisionReason: null,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      } as never,
      retryAttempts: [],
    });
    renderAt('#/incidents/10', createMockApi({ getIncidentDetails: vi.fn().mockResolvedValue(zap) }));
    expect(await screen.findByText('Automatic retry not available')).toBeInTheDocument();
    expect(screen.getByText(/Zapier cannot re-run a failed Zap run from outside/)).toBeInTheDocument();
    expect(screen.getByText(/Not yet\./)).toBeInTheDocument();
  });

  it('explains actions before use, asks for confirmation to close, and reports results', async () => {
    const api = createMockApi();
    (api.getIncidentDetails as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(makeDetails())
      .mockResolvedValueOnce(makeDetails({ incident: makeIncident({ status: 'ACKNOWLEDGED', acknowledgedAt: '2026-01-01T10:01:00.000Z' }) }))
      .mockResolvedValue(makeDetails({ incident: makeIncident({ status: 'RESOLVED', resolutionMethod: 'MANUAL: fixed key', resolvedAt: '2026-01-01T10:02:00.000Z' }) }));
    renderAt('#/incidents/10', api);

    await screen.findByRole('heading', { name: 'External service unavailable' });
    expect(screen.getByText(/retries and alerts are not changed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as seen' }));
    expect(await screen.findByText('Problem #10 marked as seen.')).toBeInTheDocument();
    expect(api.acknowledgeIncident).toHaveBeenCalledWith(10);

    fireEvent.click(screen.getByRole('button', { name: 'Close as fixed…' }));
    expect(screen.getByText(/Scheduled retries will be cancelled/)).toBeInTheDocument();
    expect(api.resolveIncident).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('What did you fix? (optional)'), { target: { value: 'fixed key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, close it' }));
    expect(await screen.findByText('Problem #10 closed.')).toBeInTheDocument();
    expect(api.resolveIncident).toHaveBeenCalledWith(10, 'MANUAL: fixed key');
    expect(screen.getByText('Closed by hand', { selector: 'strong' })).toBeInTheDocument();
  });

  it('shows a clear error when an action fails', async () => {
    const api = createMockApi({
      acknowledgeIncident: vi.fn().mockRejectedValue(new ApiError(409, 'CONFLICT', 'Incident 10 is already resolved.')),
    });
    renderAt('#/incidents/10', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as seen' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Incident 10 is already resolved. Nothing was changed');
  });

  it('shows a not-found state for unknown incidents', async () => {
    const api = createMockApi({
      getIncidentDetails: vi.fn().mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Incident 99 not found.')),
    });
    renderAt('#/incidents/99', api);
    expect(await screen.findByText('Problem not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to overview' })).toBeInTheDocument();
  });
});

describe('Workflow details', () => {
  it('explains health, shows recent runs with failed step, open problems with retry status, and keeps IDs secondary', async () => {
    const longName = `Very long automation name ${'x'.repeat(200)}`;
    const api = createMockApi({
      getWorkflow: vi.fn().mockResolvedValue(makeWorkflow({ workflowName: longName })),
      listExecutions: vi.fn().mockResolvedValue([
        makeExecution(),
        makeExecution({ id: 102, externalExecutionId: 'exec-102', status: 'SUCCESS', sanitizedErrorMessage: null, failedStep: null, isRetry: true }),
      ]),
      listIncidents: vi.fn().mockResolvedValue([makeIncident()]),
      getIncidentDetails: vi.fn().mockResolvedValue(
        makeDetails({
          retryState: { ...makeDetails().retryState!, status: 'SCHEDULED', attemptCount: 0, scheduledRetryAt: '2026-01-01T10:00:30.000Z' },
        })
      ),
    });
    renderAt('#/workflows/1', api);

    expect(await screen.findByRole('heading', { name: longName })).toBeInTheDocument();
    expect(screen.getByText(/because of 1 open problem, and 17 of the last 20 finished runs succeeded \(85%\)/)).toBeInTheDocument();
    expect(screen.getByText(/Step “Call Billing API”/)).toBeInTheDocument();
    expect(screen.getByText('(automatic retry)')).toBeInTheDocument();
    expect(screen.getByText(/Retry scheduled for/)).toBeInTheDocument();
    const page = screen.getByRole('article');
    const tech = screen.getByText('Technical details (for support)').closest('details') as HTMLElement;
    expect(tech).toHaveTextContent('wf-internal-1');
    expect(page.querySelector('header')).not.toHaveTextContent('wf-internal-1');
  });
});

describe('Setup guide', () => {
  it('shows all seven steps in order with required/optional labels and exact instructions', async () => {
    renderAt('#/setup', createMockApi());
    expect(await screen.findByRole('heading', { name: 'Set up the monitor' })).toBeInTheDocument();

    const guide = document.querySelector('.guide-details') as HTMLElement;
    const stepTitles = within(guide)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent?.replace(/^Step \d+: /, ''))
      .filter((t) => t && !/Before you start|Optional: automatic retries/.test(t));
    expect(stepTitles).toEqual([
      'Turn on Gemini explanations',
      'Connect Telegram',
      'Connect n8n',
      'Connect Zapier',
      'Send a test event',
      'Check that the event arrived',
      'Send a Telegram test message',
    ]);

    const step = (n: number) => screen.getByRole('listitem', { name: new RegExp(`^Step ${n}:`) });
    expect(within(step(1)).getByText('Optional')).toBeInTheDocument();
    expect(within(step(2)).getByText('Required')).toBeInTheDocument();
    expect(within(step(3)).getByText('Required: n8n or Zapier')).toBeInTheDocument();
    expect(within(step(4)).getByText('Required: n8n or Zapier')).toBeInTheDocument();
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      expect(within(step(n)).getByText('You need')).toBeInTheDocument();
      expect(within(step(n)).getByText('Why')).toBeInTheDocument();
      expect(within(step(n)).getByText('Success looks like')).toBeInTheDocument();
      expect(within(step(n)).getByText('If it does not work')).toBeInTheDocument();
    }

    // Exact configuration instructions.
    const before = screen.getByRole('region', { name: 'Before you start: where settings go' });
    expect(before).toHaveTextContent('backend/.env inside the project folder');
    expect(before).toHaveTextContent('Ctrl+C');
    expect(before).toHaveTextContent('npm start');
    expect(before).toHaveTextContent('It never shows the value');
    expect(within(step(1)).getByLabelText('Settings to add')).toHaveTextContent('GEMINI_API_KEY=');
    expect(within(step(2)).getByLabelText('Settings to add')).toHaveTextContent('TELEGRAM_DEFAULT_CHAT_ID=');
    expect(within(step(3)).getByLabelText('Settings to add')).toHaveTextContent('N8N_WEBHOOK_SECRET=');
    expect(within(step(3)).getAllByText(/Error Trigger/).length).toBeGreaterThan(0);
    expect(within(step(4)).getByText(/Webhooks by Zapier → Custom Request/)).toBeInTheDocument();
    expect(within(step(5)).getByLabelText('test command')).toHaveTextContent('x-webhook-secret: YOUR_N8N_WEBHOOK_SECRET');
    expect(within(step(6)).getByText(/n8n events received:/)).toHaveTextContent('4');
    expect(screen.getByText(/Signed in only\./)).toBeInTheDocument();
    expect(screen.getByText('✓ AI ready (gemini-test)')).toBeInTheDocument();
    expect(screen.getByText('Zapier secret missing')).toBeInTheDocument();
  });

  it('on a hosted server, points to the host settings and the real webhook addresses', async () => {
    const api = createMockApi({
      getSetupStatus: vi.fn().mockResolvedValue(
        makeSetup({
          hosting: {
            hosted: true,
            settingsPlace: 'Render → reliability-monitor-api → Environment',
            webhookBaseUrl: 'https://reliability-monitor-api.onrender.com',
          },
        })
      ),
    });
    renderAt('#/setup', api);
    await screen.findByRole('heading', { name: 'Set up the monitor' });
    const before = screen.getByRole('region', { name: 'Before you start: where settings go' });
    expect(before).toHaveTextContent('Render → reliability-monitor-api → Environment');
    expect(before).not.toHaveTextContent('backend/.env');
    expect(before).not.toHaveTextContent('npm start');
    const step = (n: number) => screen.getByRole('listitem', { name: new RegExp(`^Step ${n}:`) });
    expect(within(step(3)).getByLabelText('n8n webhook URL')).toHaveTextContent('https://reliability-monitor-api.onrender.com/webhooks/n8n');
    expect(within(step(3)).queryByText(/ngrok/)).toBeNull();
    expect(within(step(3)).queryByText(/make-up-a-long-random-password/)).toBeNull();
    expect(within(step(4)).getByLabelText('Zapier webhook URL')).toHaveTextContent('https://reliability-monitor-api.onrender.com/webhooks/zapier');
    expect(within(step(5)).getByLabelText('test command')).toHaveTextContent('curl -X POST https://reliability-monitor-api.onrender.com/webhooks/');
  });

  it('runs the Telegram and AI tests and shows their results', async () => {
    const api = createMockApi();
    renderAt('#/setup', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Send a Telegram test message' }));
    expect(await screen.findByText('Test message sent. Check your Telegram chat.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Test the AI connection' }));
    expect(await screen.findByText('The AI model answered with a valid explanation.')).toBeInTheDocument();
    expect(api.testTelegram).toHaveBeenCalledTimes(1);
    expect(api.testAi).toHaveBeenCalledTimes(1);
  });

  it('shows actionable messages when Telegram and Gemini are not configured', async () => {
    const api = createMockApi({
      getSetupStatus: vi.fn().mockResolvedValue(
        makeSetup({
          ai: { provider: 'disabled', model: null, configured: false },
          telegram: { botTokenConfigured: false, defaultChatConfigured: false, ready: false, timeZone: 'UTC', dashboardLinkConfigured: false },
          n8n: { secretConfigured: false, eventsReceived: 0, lastEventAt: null },
        })
      ),
    });
    renderAt('#/setup', api);
    expect(await screen.findByText('Bot token missing')).toBeInTheDocument();
    expect(screen.getByText('Not set up: built-in explanations in use')).toBeInTheDocument();
    expect(screen.getByText(/Finish step 2 first/)).toBeInTheDocument();
    // The checklist at the top says what is missing.
    expect(screen.getByRole('link', { name: 'Add Telegram keys' })).toHaveAttribute('href', '#/keys');
    expect(screen.getByRole('link', { name: 'Add a Gemini key' })).toHaveAttribute('href', '#/keys');
    expect(screen.queryByRole('button', { name: 'Send a Telegram test message' })).not.toBeInTheDocument();
  });

  it('reports a failed test with the server message', async () => {
    const api = createMockApi({
      testTelegram: vi.fn().mockResolvedValue({ ok: false, message: 'Telegram did not accept the message (Bad Request: chat not found).' }),
    });
    renderAt('#/setup', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Send a Telegram test message' }));
    await waitFor(() => expect(screen.getByText(/chat not found/)).toBeInTheDocument());
  });
});

describe('Navigation and safety', () => {
  it('opens an incident from the dashboard, supports browser back, direct links, and refresh', async () => {
    const api = createMockApi({
      listWorkflows: vi.fn().mockResolvedValue([makeWorkflow()]),
      listIncidents: vi.fn().mockResolvedValue([makeIncident()]),
    });
    renderAt('#/dashboard', api);
    fireEvent.click(await screen.findByRole('link', { name: 'See what happened' }));
    // jsdom does not follow hash links on click; emulate the browser navigation the link performs.
    window.location.hash = '#/incidents/10';
    expect(await screen.findByRole('heading', { name: 'What happened?' })).toBeInTheDocument();
    expect(api.getIncidentDetails).toHaveBeenCalledWith(10, expect.anything());

    window.history.back();
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard'));
    expect(await screen.findByRole('heading', { name: '1 automation needs attention' })).toBeInTheDocument();

    const callsBefore = (api.listWorkflows as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect((api.listWorkflows as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore + 1));
  });

  it('shows a recovered automation as "Working again", not failing, when nothing is open', async () => {
    const api = createMockApi({
      listWorkflows: vi.fn().mockResolvedValue([
        makeWorkflow({
          healthStatus: 'CRITICAL', successRate: 33, evaluatedExecutions: 3, successfulExecutions: 1,
          latestExecutionStatus: 'SUCCESS', activeCriticalIncidents: 0, activeDegradedIncidents: 0,
        }),
      ]),
      listIncidents: vi.fn().mockResolvedValue([]),
    });
    renderAt('#/dashboard', api);
    expect(await screen.findByRole('heading', { name: 'Everything is working' })).toBeInTheDocument();
    expect(screen.getByText(/1 automation failed recently and is working again/)).toBeInTheDocument();
    expect(screen.getByText('Working again')).toBeInTheDocument();
    expect(screen.queryByText('Failing')).not.toBeInTheDocument();
  });

  it('renders hostile workflow names and errors as plain text', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"> **bold** ‮evil';
    const api = createMockApi({
      listWorkflows: vi.fn().mockResolvedValue([makeWorkflow({ workflowName: hostile })]),
      listIncidents: vi.fn().mockResolvedValue([makeIncident({ workflowName: hostile, failedStep: '<script>alert(1)</script>' })]),
    });
    const { container } = renderAt('#/dashboard', api);
    expect(await screen.findAllByText(hostile)).not.toHaveLength(0);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('shows a run-history summary and the Telegram delivery note', async () => {
    const api = createMockApi({
      listExecutions: vi.fn().mockResolvedValue([
        makeExecution({ id: 3 }),
        makeExecution({ id: 2, status: 'SUCCESS', sanitizedErrorMessage: null, failedStep: null }),
        makeExecution({ id: 1, status: 'SUCCESS', sanitizedErrorMessage: null, failedStep: null }),
      ]),
    });
    renderAt('#/workflows/1', api);
    expect(await screen.findByText(/Last 3 runs \(oldest → newest\): 2 succeeded, 1 failed\./)).toBeInTheDocument();

    window.location.hash = '#/incidents/10';
    expect(await screen.findByText(/Telegram alert sent/)).toBeInTheDocument();
  });
});

describe('API client errors', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('explains a backend that is down instead of showing a bare status code', async () => {
    const { monitorApi } = await import('../src/api/client.ts');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 500 })));
    await expect(monitorApi.listWorkflows()).rejects.toThrow(/not responding \(HTTP 500\)\. Check that the backend is running/);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(monitorApi.listWorkflows()).rejects.toThrow(/Could not reach the monitor server/);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Incident 9 not found.' } }), { status: 404 })));
    await expect(monitorApi.listWorkflows()).rejects.toThrow('Incident 9 not found.');
  });
});

describe('Home page and walkthroughs', () => {
  it('shows the product funnel to visitors, with sign-in and five walkthroughs', async () => {
    const api = createMockApi({ authStatus: vi.fn().mockResolvedValue({ user: null, needsFirstAccount: false, signupOpen: true }) });
    renderAt('#/', api);
    expect(await screen.findByRole('heading', { level: 1, name: /Know the moment your automations break/ })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Get started' })[0]).toHaveAttribute('href', '#/signup');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '#/login');
    // Example Telegram alert and the agent hand-off are shown as images with descriptions.
    expect(screen.getAllByRole('img', { name: 'Example Telegram alert' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('img', { name: 'The copied brief pasted into an AI agent' })).toBeInTheDocument();
    // The FAQ answers how fixing works: no AI edits to workflows.
    expect(screen.getByText('Does it fix my workflows with AI?')).toBeInTheDocument();
    expect(screen.getByText(/It never edits your workflows/)).toBeInTheDocument();

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    expect(screen.getByRole('button', { name: /^Play: From failure to fixed/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Connect n8n/ }));
    expect(screen.getByRole('button', { name: /^Play: Connect an n8n workflow/ })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^Scene 2: / })[0]);
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    // The walkthroughs are labelled as illustrations, not recordings.
    expect(screen.getByText(/illustrations, not recordings/)).toBeInTheDocument();
  });

  it('asks for sign-in before any dashboard page, then opens it', async () => {
    const user = { id: 1, name: 'Sam', email: 'sam@example.com', createdAt: '2026-01-01T00:00:00.000Z' };
    const api = createMockApi({
      authStatus: vi.fn().mockResolvedValue({ user: null, needsFirstAccount: false, signupOpen: false }),
      login: vi.fn().mockResolvedValue({ user }),
      listWorkflows: vi.fn().mockResolvedValue([makeWorkflow()]),
      listIncidents: vi.fn().mockResolvedValue([makeIncident()]),
    });
    renderAt('#/incidents/10', api);
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(api.getIncidentDetails).not.toHaveBeenCalled();
    expect(screen.getByText('Need access? Ask the owner of this monitor.')).toBeInTheDocument();
    const pw = screen.getByLabelText('Password') as HTMLInputElement;
    expect(pw.type).toBe('password');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: ' sam@example.com ' } });
    fireEvent.change(pw, { target: { value: 'correct horse battery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(api.login).toHaveBeenCalledWith({ email: 'sam@example.com', password: 'correct horse battery' }));
    // Stays on the problem the alert linked to.
    expect(await screen.findByRole('heading', { name: 'What happened?' })).toBeInTheDocument();
    expect(screen.getByText('Sam')).toBeInTheDocument();
  });

  it('creates the owner account on first visit and checks the password length first', async () => {
    const api = createMockApi({
      authStatus: vi.fn().mockResolvedValue({ user: null, needsFirstAccount: true, signupOpen: true }),
      signup: vi.fn().mockResolvedValue({ user: { id: 1, name: 'Sam', email: 's@example.com', createdAt: '' } }),
    });
    renderAt('#/login', api);
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 's@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('at least 10 characters');
    expect(api.signup).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(api.signup).toHaveBeenCalledWith({ name: 'Sam', email: 's@example.com', password: 'long enough pass' }));
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard'));
  });

  it('asks for the setup code before creating the owner account on a hosted instance', async () => {
    const api = createMockApi({
      authStatus: vi.fn().mockResolvedValue({ user: null, needsFirstAccount: true, signupOpen: true, setupCodeRequired: true }),
      signup: vi.fn().mockResolvedValue({ user: { id: 1, name: 'Sam', email: 's@example.com', createdAt: '' } }),
    });
    renderAt('#/login', api);
    fireEvent.change(await screen.findByLabelText('Setup code'), { target: { value: ' code-123 ' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 's@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long enough pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() =>
      expect(api.signup).toHaveBeenCalledWith({ name: 'Sam', email: 's@example.com', password: 'long enough pass', setupCode: 'code-123' })
    );
  });

  it('copies a ready-to-paste brief for an AI agent and shows where the problem stands', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const api = createMockApi({
      getIncidentDetails: vi.fn().mockResolvedValue(
        makeDetails({ platformLink: { url: 'https://team.app.n8n.cloud/workflow/wf/executions/5', label: 'Open the run in n8n' } })
      ),
    });
    renderAt('#/incidents/10', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy for AI agent' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('# Problem #10: brief'));
    expect(api.getAgentBrief).toHaveBeenCalledWith(10);
    expect(await screen.findByText(/Paste it into your AI agent/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open the run in n8n/ })).toHaveAttribute('href', 'https://team.app.n8n.cloud/workflow/wf/executions/5');
    const tracker = screen.getByRole('list', { name: 'Where this problem stands' });
    expect(tracker).toHaveTextContent('Alerted');
    expect(tracker).toHaveTextContent('Waiting for a good run');
  });
});

describe('API keys (bring your own key)', () => {
  it('never prefills keys, shows where each comes from, saves trimmed values, and clears the form', async () => {
    const api = createMockApi({
      getSetupStatus: vi.fn().mockResolvedValue(
        makeSetup({
          ai: { provider: 'gemini', model: 'gemini-test', configured: true, keySource: 'env' },
          keysEditable: true,
          telegram: {
            botTokenConfigured: true, defaultChatConfigured: true, ready: true, timeZone: 'UTC',
            dashboardLinkConfigured: false, tokenSource: 'dashboard', chatSource: 'env',
          },
        })
      ),
    });
    renderAt('#/keys', api);
    expect(await screen.findByRole('heading', { name: 'API keys' , level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Key: from server settings')).toBeInTheDocument();
    expect(screen.getByText('Bot token: saved on this dashboard')).toBeInTheDocument();
    expect(screen.getByText('Chat: from server settings')).toBeInTheDocument();

    const keyInput = screen.getByLabelText('Gemini API key') as HTMLInputElement;
    expect(keyInput.value).toBe('');
    expect(keyInput.type).toBe('password');
    expect(keyInput.autocomplete).toBe('off');

    fireEvent.change(keyInput, { target: { value: '  AIza-new-key-1234567890  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save and verify' })[0]);
    expect(await screen.findByText('Gemini accepted the key. Saved.')).toBeInTheDocument();
    expect(api.saveGeminiKey).toHaveBeenCalledWith({ apiKey: 'AIza-new-key-1234567890', model: undefined });
    expect(keyInput.value).toBe('');

    // Remove only shows for keys saved on the dashboard.
    const removeButtons = screen.getAllByRole('button', { name: /^Remove saved key/ });
    expect(removeButtons).toHaveLength(1);
    fireEvent.click(removeButtons[0]);
    await waitFor(() => expect(api.removeKeys).toHaveBeenCalledWith('telegram'));
  });

  it('keeps the typed value and shows the reason when a key is rejected', async () => {
    const api = createMockApi({
      saveTelegramKeys: vi.fn().mockResolvedValue({ ok: false, message: 'Telegram rejected this bot token. Copy it again from @BotFather.' }),
    });
    renderAt('#/keys', api);
    const token = (await screen.findByLabelText('Bot token')) as HTMLInputElement;
    fireEvent.change(token, { target: { value: '123:bad' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save and verify' })[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Telegram rejected this bot token');
    expect(token.value).toBe('123:bad');
    // Empty submit explains what to do instead of calling the server.
    fireEvent.change(token, { target: { value: '' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save and verify' })[1]);
    expect(await screen.findByText('Paste a bot token, a chat ID, or both first.')).toBeInTheDocument();
    expect(api.saveTelegramKeys).toHaveBeenCalledTimes(1);
  });

  it('labels navigation links so they stay usable when only icons show on phones', async () => {
    renderAt('#/dashboard', createMockApi());
    for (const name of ['Overview', 'Setup', 'API keys', 'Product tour']) {
      expect(await screen.findByRole('link', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});
