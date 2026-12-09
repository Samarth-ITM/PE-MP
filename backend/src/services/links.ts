import type { SourcePlatform } from '../types/monitoring.js';

export interface LinkSettings {
  /** Dashboard address, e.g. https://monitor.example.com (no trailing slash). */
  dashboardUrl?: string | null;
  /** n8n address, e.g. https://you.app.n8n.cloud. */
  n8nBaseUrl?: string | null;
}

export interface LinkButton {
  text: string;
  url: string;
}

/** Deep link to one problem in the dashboard, or null when no dashboard address is configured. */
export function incidentUrl(settings: LinkSettings, incidentId: number): string | null {
  return settings.dashboardUrl ? `${settings.dashboardUrl}/#/incidents/${incidentId}` : null;
}

/**
 * Where the user can see the run in their own platform. n8n links to the exact execution when the
 * n8n address is known; Zapier has no public per-run link, so it opens the Zap run history.
 */
export function platformRunUrl(
  settings: LinkSettings,
  platform: SourcePlatform,
  externalWorkflowId: string,
  externalExecutionId?: string | null
): string | null {
  // Sample runs from the in-app demo buttons have no real run to open.
  if (externalWorkflowId?.startsWith('sample-')) return null;
  if (platform === 'n8n') {
    if (!settings.n8nBaseUrl) return null;
    const wf = encodeURIComponent(externalWorkflowId);
    return externalExecutionId && /^\d+$/.test(externalExecutionId)
      ? `${settings.n8nBaseUrl}/workflow/${wf}/executions/${encodeURIComponent(externalExecutionId)}`
      : `${settings.n8nBaseUrl}/workflow/${wf}`;
  }
  return 'https://zapier.com/app/history';
}

export function platformLinkLabel(platform: SourcePlatform): string {
  return platform === 'n8n' ? 'Open the run in n8n' : 'Open Zap runs in Zapier';
}

/**
 * Telegram only accepts button links to public addresses, so buttons are added only for https
 * links that do not point at this computer or a private network. Others stay as text.
 */
export function isPublicHttpsUrl(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host.includes(':')) return false;
    return host.includes('.');
  } catch {
    return false;
  }
}
