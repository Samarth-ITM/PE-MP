import { DemoPanel } from './components/DemoPanel.tsx';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { ApiError, monitorApi, type MonitorApi } from './api/client.ts';
import { IncidentDetail } from './components/IncidentDetail.tsx';
import { Overview } from './components/Overview.tsx';
import { SetupGuide } from './components/SetupGuide.tsx';
import { ErrorState, LoadingState, BackLink } from './components/ui.tsx';
import { WorkflowDetail } from './components/WorkflowDetail.tsx';
import { ApiKeys } from './components/ApiKeys.tsx';
import { AuthPage } from './components/AuthPage.tsx';
import { Wordmark } from './components/Brand.tsx';
import { Landing } from './components/Landing.tsx';
import { IconGrid, IconHome, IconKey, IconList, IconLogout, IconRefresh } from './components/Icons.tsx';
import { copyText } from './utils/clipboard.ts';
import type {
  AuthStatus,
  AuthUser,
  ExecutionHistoryItem,
  IncidentDetailsView,
  IncidentListItem,
  SetupStatus,
  WorkflowOverviewItem,
} from './types/api.ts';
import { formatTimestamp } from './utils/format.ts';

/** "just now", "40 s ago", "3 min ago", "2 h ago" for the topbar freshness label. */
function formatAgo(seconds: number): string {
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `${Math.floor(seconds / 3600)} h ago`;
}

export interface AppProps {
  api?: MonitorApi;
  /** Background refresh interval; 0 disables it (used in tests). */
  refreshIntervalMs?: number;
}

type Route =
  | { name: 'home' }
  | { name: 'login' }
  | { name: 'signup' }
  | { name: 'overview' }
  | { name: 'workflow'; id: number }
  | { name: 'incident'; id: number }
  | { name: 'setup' }
  | { name: 'keys' };

type AppRouteName = 'overview' | 'workflow' | 'incident' | 'setup' | 'keys';

function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, '');
  const wf = /^\/workflows\/(\d+)$/.exec(path);
  if (wf) return { name: 'workflow', id: Number(wf[1]) };
  const inc = /^\/incidents\/(\d+)$/.exec(path);
  if (inc) return { name: 'incident', id: Number(inc[1]) };
  if (path === '/dashboard') return { name: 'overview' };
  if (path === '/setup') return { name: 'setup' };
  if (path === '/keys') return { name: 'keys' };
  if (path === '/login') return { name: 'login' };
  if (path === '/signup') return { name: 'signup' };
  return { name: 'home' };
}

const isAppRoute = (r: Route): r is Extract<Route, { name: AppRouteName }> =>
  r.name !== 'home' && r.name !== 'login' && r.name !== 'signup';

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      const next = parseHash(window.location.hash);
      // Keep the same object when nothing changed, so data is not reloaded needlessly.
      setRoute((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
        window.scrollTo(0, 0);
        return next;
      });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

type Load<T> =
  | { state: 'loading'; data: T | null }
  | { state: 'ready'; data: T }
  | { state: 'error'; data: T | null; message: string; notFound: boolean };

function errorLoad<T>(err: unknown, data: T | null): Load<T> {
  return {
    state: 'error',
    data,
    message: err instanceof Error ? err.message : 'Something went wrong while loading.',
    notFound: err instanceof ApiError && err.status === 404,
  };
}

interface OverviewData {
  workflows: WorkflowOverviewItem[];
  incidents: IncidentListItem[];
}

interface WorkflowData {
  workflow: WorkflowOverviewItem;
  executions: ExecutionHistoryItem[];
  openIncidents: IncidentDetailsView[];
  pastIncidents: IncidentListItem[];
}

export function App({ api = monitorApi, refreshIntervalMs = 30_000 }: AppProps) {
  const route = useRoute();
  const [now, setNow] = useState(() => Date.now());
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [overview, setOverview] = useState<Load<OverviewData>>({ state: 'loading', data: null });
  const [workflow, setWorkflow] = useState<Load<WorkflowData>>({ state: 'loading', data: null });
  const [incident, setIncident] = useState<Load<IncidentDetailsView>>({ state: 'loading', data: null });
  const [setup, setSetup] = useState<Load<SetupStatus>>({ state: 'loading', data: null });
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [auth, setAuth] = useState<Load<AuthStatus>>({ state: 'loading', data: null });
  const [toast, setToast] = useState<string | null>(null);
  const user: AuthUser | null = auth.data?.user ?? null;

  const loadAuth = useCallback(async () => {
    try {
      const data = await api.authStatus();
      setAuth({ state: 'ready', data });
    } catch (err) {
      setAuth((prev) => errorLoad(err, prev.data));
    }
  }, [api]);
  useEffect(() => {
    void loadAuth();
  }, [loadAuth]);

  /** A 401 means the session ended (expired or signed out elsewhere): show the sign-in page. */
  const handleAuthError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) {
      setAuth((prev) => (prev.data ? { state: 'ready', data: { ...prev.data, user: null } } : prev));
    }
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const copyBrief = useCallback(
    async (incidentId?: number) => {
      try {
        const text = await api.getAgentBrief(incidentId);
        await copyText(text);
        setToast(incidentId ? `Problem #${incidentId} copied. Paste it into your AI agent.` : 'All open problems copied. Paste them into your AI agent.');
      } catch (err) {
        handleAuthError(err);
        setToast(err instanceof Error ? err.message : 'Could not copy.');
      }
    },
    [api, handleAuthError]
  );

  const loadOverview = useCallback(
    async (signal?: AbortSignal, quiet = false) => {
      if (!quiet) setOverview((prev) => ({ state: 'loading', data: prev.data }));
      try {
        const [workflows, incidents] = await Promise.all([
          api.listWorkflows(signal),
          api.listIncidents(signal),
        ]);
        if (signal?.aborted) return;
        setOverview({ state: 'ready', data: { workflows, incidents } });
        setLastUpdated(new Date().toISOString());
      } catch (err) {
        if (signal?.aborted) return;
        handleAuthError(err);
        setOverview((prev) => errorLoad(err, prev.data));
      }
    },
    [api, handleAuthError]
  );

  const loadWorkflow = useCallback(
    async (id: number, signal?: AbortSignal, quiet = false) => {
      if (!quiet) setWorkflow({ state: 'loading', data: null });
      try {
        const [wf, executions, incidents] = await Promise.all([
          api.getWorkflow(id, signal),
          api.listExecutions(id, signal),
          api.listIncidents(signal),
        ]);
        const openIds = incidents
          .filter((i) => i.workflowId === id && i.status !== 'RESOLVED')
          .slice(0, 5)
          .map((i) => i.id);
        const openIncidents = await Promise.all(openIds.map((iid) => api.getIncidentDetails(iid, signal)));
        if (signal?.aborted) return;
        const pastIncidents = incidents.filter((i) => i.workflowId === id);
        setWorkflow({ state: 'ready', data: { workflow: wf, executions, openIncidents, pastIncidents } });
        setLastUpdated(new Date().toISOString());
      } catch (err) {
        if (signal?.aborted) return;
        handleAuthError(err);
        setWorkflow((prev) => errorLoad(err, quiet ? prev.data : null));
      }
    },
    [api, handleAuthError]
  );

  const loadIncident = useCallback(
    async (id: number, signal?: AbortSignal, quiet = false) => {
      if (!quiet) setIncident({ state: 'loading', data: null });
      try {
        const data = await api.getIncidentDetails(id, signal);
        if (signal?.aborted) return;
        setIncident({ state: 'ready', data });
        setLastUpdated(new Date().toISOString());
      } catch (err) {
        if (signal?.aborted) return;
        handleAuthError(err);
        setIncident((prev) => errorLoad(err, quiet ? prev.data : null));
      }
    },
    [api, handleAuthError]
  );

  const loadSetup = useCallback(
    async (signal?: AbortSignal, quiet = false) => {
      if (!quiet) setSetup((prev) => ({ state: 'loading', data: prev.data }));
      try {
        const data = await api.getSetupStatus(signal);
        if (signal?.aborted) return;
        setSetup({ state: 'ready', data });
      } catch (err) {
        if (signal?.aborted) return;
        handleAuthError(err);
        setSetup((prev) => errorLoad(err, prev.data));
      }
    },
    [api, handleAuthError]
  );

  const loadCurrent = useCallback(
    (signal?: AbortSignal, quiet = false) => {
      setNow(Date.now());
      switch (route.name) {
        case 'workflow':
          return loadWorkflow(route.id, signal, quiet);
        case 'incident':
          return loadIncident(route.id, signal, quiet);
        case 'setup':
        case 'keys':
          return loadSetup(signal, quiet);
        case 'overview':
          // Setup status powers the "get connected" checklist and the alerts-off notice.
          return Promise.all([loadOverview(signal, quiet), loadSetup(signal, true)]).then(() => undefined);
        default:
          return Promise.resolve();
      }
    },
    [route, loadOverview, loadWorkflow, loadIncident, loadSetup]
  );

  const signedIn = user !== null;
  useEffect(() => {
    if (!signedIn || !isAppRoute(route)) return undefined;
    const controller = new AbortController();
    setActionError(null);
    setAnnouncement(null);
    void loadCurrent(controller.signal);
    return () => controller.abort();
  }, [loadCurrent, signedIn, route]);

  // Quiet background refresh so "Has it been fixed?" updates without a manual reload.
  useEffect(() => {
    if (!refreshIntervalMs || !signedIn || !isAppRoute(route) || route.name === 'setup' || route.name === 'keys') return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadCurrent(undefined, true);
    }, refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [loadCurrent, refreshIntervalMs, route, signedIn]);

  const runAction = async (incidentId: number, action: () => Promise<unknown>, done: string) => {
    setActionPending(true);
    setActionError(null);
    setAnnouncement(null);
    try {
      await action();
      await loadIncident(incidentId, undefined, true);
      setAnnouncement(done);
    } catch (err) {
      setActionError(
        `${err instanceof Error ? err.message : 'The change could not be saved.'} Nothing was changed; please try again.`
      );
    } finally {
      setActionPending(false);
    }
  };

  const isLoading =
    (route.name === 'overview' && overview.state === 'loading') ||
    (route.name === 'workflow' && workflow.state === 'loading') ||
    (route.name === 'incident' && incident.state === 'loading') ||
    ((route.name === 'setup' || route.name === 'keys') && setup.state === 'loading');

  // Ticks every 5 s so "updated 12 s ago" stays honest without refetching.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!refreshIntervalMs) return undefined;
    const t = window.setInterval(() => setClock(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, [refreshIntervalMs]);
  const ago = lastUpdated ? Math.max(0, Math.round((clock - new Date(lastUpdated).getTime()) / 1000)) : null;

  const navItems: Array<{ href: string; label: string; icon: ReactElement; active: boolean }> = [
    { href: '#/dashboard', label: 'Overview', icon: <IconGrid />, active: route.name === 'overview' || route.name === 'workflow' || route.name === 'incident' },
    { href: '#/setup', label: 'Setup', icon: <IconList />, active: route.name === 'setup' },
    { href: '#/keys', label: 'API keys', icon: <IconKey />, active: route.name === 'keys' },
    { href: '#/', label: 'Product tour', icon: <IconHome />, active: false },
  ];
  const pageTitle: Record<AppRouteName, string> = {
    overview: 'Overview',
    workflow: 'Automation',
    incident: 'Problem details',
    setup: 'Setup',
    keys: 'API keys',
  };

  const signOut = async () => {
    try {
      await api.logout();
    } finally {
      setAuth((prev) => (prev.data ? { state: 'ready', data: { ...prev.data, user: null } } : prev));
      window.location.hash = '#/';
    }
  };
  const onSignedIn = (signed: AuthUser) => {
    setAuth((prev) => ({ state: 'ready', data: { needsFirstAccount: false, signupOpen: prev.data?.signupOpen ?? false, user: signed } }));
    if (route.name === 'login' || route.name === 'signup') window.location.hash = '#/dashboard';
  };

  const toastEl = toast ? (
    <div className="toast" role="status" aria-live="polite">
      {toast}
    </div>
  ) : null;

  if (route.name === 'home') {
    return <Landing signedIn={signedIn} />;
  }
  if (!auth.data) {
    return auth.state === 'error' ? (
      <div className="auth-wait">
        <ErrorState title="Could not reach the monitor" message={auth.message} onRetry={() => void loadAuth()} />
      </div>
    ) : (
      <div className="auth-wait">
        <LoadingState message="Loading…" />
      </div>
    );
  }
  if (!isAppRoute(route) || !user) {
    if (user) {
      window.location.hash = '#/dashboard';
      return null;
    }
    return <AuthPage mode={route.name === 'signup' ? 'signup' : 'login'} status={auth.data} api={api} onSignedIn={onSignedIn} />;
  }

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <aside className="sidebar">
        <a href="#/dashboard" className="brand" aria-label="Reliability Monitor dashboard">
          <Wordmark />
        </a>
        <nav aria-label="Main" className="side-nav">
          {navItems.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="side-link"
              aria-label={item.label}
              title={item.label}
              aria-current={item.active ? 'page' : undefined}
            >
              {item.icon}
              <span>{item.label}</span>
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip" title={user.email}>
            <span className="avatar" aria-hidden="true">
              {user.name.trim().charAt(0).toUpperCase() || '?'}
            </span>
            <span className="user-text">
              <strong>{user.name}</strong>
              <span>{user.email}</span>
            </span>
          </div>
          <button type="button" className="side-link side-button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out">
            <IconLogout />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <div className="workspace">
        <div className="topbar">
          <h1 className="topbar-title">{pageTitle[route.name]}</h1>
          <div className="topbar-actions">
            <span className={`live-indicator ${refreshIntervalMs ? 'is-live' : ''}`} title="The page refreshes itself every 30 seconds">
              <span className="live-dot live-ok" aria-hidden="true" />
              {refreshIntervalMs ? 'Live' : 'Manual'}
              {ago !== null ? <span className="live-ago"> · updated {formatAgo(ago)}</span> : null}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={isLoading}
              onClick={() => void loadCurrent()}
            >
              <IconRefresh size={15} className={isLoading ? 'spin' : undefined} />
              Refresh
            </button>
          </div>
        </div>

      <main id="main-content" className="app-main" tabIndex={-1}>
        <div aria-live="polite" className="live-region">
          {announcement ? <p className="banner banner-ok">{announcement}</p> : null}
        </div>

        {route.name === 'overview' ? (
          overview.data ? (
            <>
              {overview.state === 'error' ? (
                <p className="banner banner-error" role="alert">
                  Could not refresh: {overview.message}
                </p>
              ) : null}
              {auth.data?.isOwner ? <DemoPanel api={api} onChanged={() => void loadOverview(undefined, true)} /> : null}
              <Overview
                workflows={overview.data.workflows}
                incidents={overview.data.incidents}
                now={now}
                onCopyBrief={(id) => void copyBrief(id)}
                setup={setup.data}
              />
            </>
          ) : overview.state === 'error' ? (
            <ErrorState
              title="Could not load your automations"
              message={overview.message}
              onRetry={() => void loadOverview()}
            />
          ) : (
            <LoadingState message="Loading your automations…" />
          )
        ) : null}

        {route.name === 'workflow' ? (
          workflow.data ? (
            <WorkflowDetail {...workflow.data} now={now} />
          ) : workflow.state === 'error' ? (
            <>
              <BackLink />
              <ErrorState
                title={workflow.notFound ? 'Automation not found' : 'Could not load this automation'}
                message={
                  workflow.notFound
                    ? 'This automation does not exist in the monitor. It may have been removed, or the link is wrong.'
                    : workflow.message
                }
                onRetry={workflow.notFound ? undefined : () => void loadWorkflow(route.id)}
              />
            </>
          ) : (
            <LoadingState message="Loading automation details…" />
          )
        ) : null}

        {route.name === 'incident' ? (
          incident.data ? (
            <IncidentDetail
              details={incident.data}
              actionPending={actionPending}
              actionError={actionError}
              onCopyBrief={(id) => void copyBrief(id)}
              onAcknowledge={(id) =>
                runAction(id, () => api.acknowledgeIncident(id), `Problem #${id} marked as seen.`)
              }
              onResolve={(id, note) =>
                runAction(
                  id,
                  () => api.resolveIncident(id, note && note.trim() ? `MANUAL: ${note.trim()}` : undefined),
                  `Problem #${id} closed.`
                )
              }
            />
          ) : incident.state === 'error' ? (
            <>
              <BackLink />
              <ErrorState
                title={incident.notFound ? 'Problem not found' : 'Could not load this problem'}
                message={
                  incident.notFound
                    ? 'There is no problem with this number. Check the number in your Telegram alert.'
                    : incident.message
                }
                onRetry={incident.notFound ? undefined : () => void loadIncident(route.id)}
              />
            </>
          ) : (
            <LoadingState message="Loading problem details…" />
          )
        ) : null}

        {route.name === 'setup' ? (
          setup.data ? (
            <SetupGuide status={setup.data} api={api} onRecheck={() => void loadSetup()} now={now} />
          ) : setup.state === 'error' ? (
            <ErrorState
              title="Could not check the setup"
              message={setup.message}
              onRetry={() => void loadSetup()}
            />
          ) : (
            <LoadingState message="Checking your setup…" />
          )
        ) : null}

        {route.name === 'keys' ? (
          setup.data ? (
            <ApiKeys status={setup.data} api={api} onChanged={() => void loadSetup(undefined, true)} />
          ) : setup.state === 'error' ? (
            <ErrorState title="Could not load your keys" message={setup.message} onRetry={() => void loadSetup()} />
          ) : (
            <LoadingState message="Checking your keys…" />
          )
        ) : null}
      </main>

      <footer className="app-footer">
        {lastUpdated ? <p>Data updated {formatTimestamp(lastUpdated)}.</p> : null}
        <p>Signed in as {user.email}. Saved keys are encrypted and never shown.</p>
      </footer>
      </div>
      {toastEl}
    </div>
  );
}
