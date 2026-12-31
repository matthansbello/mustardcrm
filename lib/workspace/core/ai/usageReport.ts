/**
 * Admin usage dashboard (notionprd.md §9.2: "Admin dashboard of usage and estimated cost").
 * Pure: turns ws_ai_usage docs into the shape Settings → AI shows.
 */
import type { AiFeature, AiUsageCounters, AiUsageDoc } from '../../shared/types';

export interface AiUsageReport {
  month: string;
  total: AiUsageCounters;
  byMember: (AiUsageCounters & { uid: string })[];
  byFeature: (AiUsageCounters & { feature: AiFeature })[];
  /** Workspace totals for earlier months, newest first. */
  history: (AiUsageCounters & { month: string })[];
}

const ZERO: AiUsageCounters = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

function counters(d: Partial<AiUsageCounters> | undefined): AiUsageCounters {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return { requests: n(d?.requests), inputTokens: n(d?.inputTokens), outputTokens: n(d?.outputTokens), costUsd: Math.round(n(d?.costUsd) * 10_000) / 10_000 };
}

const tokens = (c: AiUsageCounters) => c.inputTokens + c.outputTokens;

/** The `count` months ending with `month` (YYYY-MM), newest first. */
export function previousMonths(month: string, count: number): string[] {
  const [y, m] = month.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/**
 * `monthDocs`: this month's docs (the workspace total and one per member);
 * `historyTotals`: workspace totals of earlier months (missing months count as zero).
 */
export function buildUsageReport(month: string, monthDocs: Partial<AiUsageDoc>[], historyTotals: { month: string; doc: Partial<AiUsageDoc> | null }[]): AiUsageReport {
  const totalDoc = monthDocs.find((d) => d.uid === null || d.uid === undefined);
  const byMember = monthDocs
    .filter((d) => typeof d.uid === 'string' && d.uid)
    .map((d) => ({ uid: d.uid as string, ...counters(d) }))
    .sort((a, b) => tokens(b) - tokens(a));
  const byFeature = Object.entries(totalDoc?.byFeature ?? {})
    .map(([feature, c]) => ({ feature: feature as AiFeature, ...counters(c) }))
    .sort((a, b) => tokens(b) - tokens(a));
  return {
    month,
    total: totalDoc ? counters(totalDoc) : { ...ZERO },
    byMember,
    byFeature,
    history: historyTotals.map((h) => ({ month: h.month, ...counters(h.doc ?? undefined) })),
  };
}
