import { describe, expect, it } from 'vitest';
import { summarizeCauses } from '../src/components/WorkflowDetail.tsx';
import type { IncidentListItem } from '../src/types/api.ts';

function incident(id: number, over: Partial<IncidentListItem>): IncidentListItem {
  return {
    id,
    workflowId: 1,
    incidentType: 'FAILURE',
    errorCategory: 'http_503',
    status: 'RESOLVED',
    severity: 'CRITICAL',
    failureCount: 3,
    firstFailureAt: '2026-12-01T10:00:00.000Z',
    latestFailureAt: '2026-12-01T10:05:00.000Z',
    aiSummary: null,
    aiSummaryStatus: null,
    sanitizedDiagnosticError: null,
    acknowledgedAt: null,
    resolvedAt: null,
    ...over,
  } as IncidentListItem;
}

describe('summarizeCauses', () => {
  it('groups problems by cause, counts repeats and failures, and puts repeat causes first', () => {
    const causes = summarizeCauses([
      incident(1, {}),
      incident(2, { latestFailureAt: '2026-12-05T09:00:00.000Z', failureCount: 4, status: 'OPEN' }),
      incident(3, { incidentType: 'DELAY', errorCategory: 'delay', failureCount: 1 }),
    ]);
    expect(causes).toHaveLength(2);
    expect(causes[0]).toMatchObject({ problems: 2, failures: 7, open: 1, latestId: 2 });
    expect(causes[1]).toMatchObject({ title: 'Running slower than expected', problems: 1, open: 0 });
  });

  it('returns nothing when there are no problems', () => {
    expect(summarizeCauses([])).toEqual([]);
  });
});
