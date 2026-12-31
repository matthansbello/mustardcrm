/**
 * AI usage accounting (notionprd.md §9.2: per-user and per-workspace monthly limits tracked in
 * ws_ai_usage; admin dashboard of usage and estimated cost). Framework-free.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_AI_LIMITS, DEFAULT_TIMEZONE } from '../../shared/config';
import type { AiFeature, AiLimits, AiUsageDoc, Workspace } from '../../shared/types';
import { estimateCostUsd } from './config';
import type { AiUsage } from './provider';

/** YYYY-MM of `at` in `timeZone`. */
export function usageMonth(at: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(at);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    if (y && m) return `${y}-${m}`;
  } catch {
    // fall through to UTC
  }
  return at.toISOString().slice(0, 7);
}

export const userUsageId = (workspaceId: string, uid: string, month: string) => `${workspaceId}_${uid}_${month}`;
export const workspaceUsageId = (workspaceId: string, month: string) => `${workspaceId}__workspace_${month}`;

export function aiLimitsOf(workspace: Pick<Workspace, 'settings'> | null | undefined): AiLimits {
  const custom = workspace?.settings?.aiLimits ?? {};
  const pick = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
  return {
    userMonthlyTokens: pick(custom.userMonthlyTokens, DEFAULT_AI_LIMITS.userMonthlyTokens),
    workspaceMonthlyTokens: pick(custom.workspaceMonthlyTokens, DEFAULT_AI_LIMITS.workspaceMonthlyTokens),
    perMinute: pick(custom.perMinute, DEFAULT_AI_LIMITS.perMinute),
  };
}

const tokensOf = (d: Partial<AiUsageDoc> | undefined) => (d?.inputTokens ?? 0) + (d?.outputTokens ?? 0);

export interface UsageSnapshot {
  month: string;
  userTokens: number;
  workspaceTokens: number;
}

export async function readUsage(db: Firestore, workspaceId: string, uid: string | null, month: string): Promise<UsageSnapshot> {
  const wsRef = db.collection(COLLECTIONS.aiUsage).doc(workspaceUsageId(workspaceId, month));
  const refs = uid ? [db.collection(COLLECTIONS.aiUsage).doc(userUsageId(workspaceId, uid, month)), wsRef] : [wsRef];
  const snaps = await db.getAll(...refs);
  const user = uid ? (snaps[0].data() as AiUsageDoc | undefined) : undefined;
  const ws = snaps[snaps.length - 1].data() as AiUsageDoc | undefined;
  return { month, userTokens: tokensOf(user), workspaceTokens: tokensOf(ws) };
}

/** Which limit (if any) is already used up. */
export function limitReached(usage: UsageSnapshot, limits: AiLimits, hasUser: boolean): 'user' | 'workspace' | null {
  if (usage.workspaceTokens >= limits.workspaceMonthlyTokens) return 'workspace';
  if (hasUser && usage.userTokens >= limits.userMonthlyTokens) return 'user';
  return null;
}

export const AI_LIMIT_MESSAGE = {
  user: "You've reached your AI limit for this month. It resets on the 1st; an admin can raise it in Settings → AI.",
  workspace: "The workspace has reached its AI limit for this month. An admin can raise it in Settings → AI.",
} as const;

/**
 * Add one call's usage to the member's and the workspace's monthly counters. `uid` null for
 * system work (e.g. indexing), which counts against the workspace only.
 */
export async function recordAiUsage(
  db: Firestore,
  input: { workspaceId: string; uid: string | null; feature: AiFeature; usage: AiUsage; timeZone?: string; at?: Date }
): Promise<void> {
  const { workspaceId, uid, feature, usage } = input;
  if (!usage.inputTokens && !usage.outputTokens) return;
  const month = usageMonth(input.at, input.timeZone);
  const cost = estimateCostUsd(usage.model, usage.inputTokens, usage.outputTokens);
  const inc = (n: number) => FieldValue.increment(n);
  const delta = (base: Record<string, unknown>) => ({
    ...base,
    workspaceId,
    month,
    requests: inc(1),
    inputTokens: inc(usage.inputTokens),
    outputTokens: inc(usage.outputTokens),
    costUsd: inc(cost),
    byFeature: {
      [feature]: { requests: inc(1), inputTokens: inc(usage.inputTokens), outputTokens: inc(usage.outputTokens), costUsd: inc(cost) },
    },
    updatedAt: new Date().toISOString(),
  });
  const batch = db.batch();
  batch.set(db.collection(COLLECTIONS.aiUsage).doc(workspaceUsageId(workspaceId, month)), delta({ uid: null }), { merge: true });
  if (uid) batch.set(db.collection(COLLECTIONS.aiUsage).doc(userUsageId(workspaceId, uid, month)), delta({ uid }), { merge: true });
  await batch.commit();
}
