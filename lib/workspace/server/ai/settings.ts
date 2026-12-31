import 'server-only';
/**
 * Settings → AI (admins): the workspace switch, limits and the usage dashboard. ws_ai_usage
 * is server-only, so the dashboard reads it here.
 */
import { z } from 'zod';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import { isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';
import type { AiUsageDoc, Workspace } from '@/lib/workspace/shared/types';
import { aiLimitsOf, usageMonth, workspaceUsageId } from '@/lib/workspace/core/ai/usage';
import { buildUsageReport, previousMonths, type AiUsageReport } from '@/lib/workspace/core/ai/usageReport';
import { recordAudit } from '@/lib/workspace/core/records';
import { HttpError, nowIso, type WsContext } from '../context';

const tokens = z.number().int().min(0).max(1_000_000_000_000);
export const aiSettingsSchema = z.object({
  aiEnabled: z.boolean().optional(),
  aiLimits: z
    .object({
      userMonthlyTokens: tokens.optional(),
      workspaceMonthlyTokens: tokens.optional(),
      perMinute: z.number().int().min(0).max(1000).optional(),
    })
    .optional(),
});
export type AiSettingsInput = z.infer<typeof aiSettingsSchema>;

function assertAdmin(ctx: WsContext) {
  if (!isWorkspaceAdmin(ctx.member?.role)) throw new HttpError(403, 'Only workspace admins can do that.', 'forbidden');
}

async function loadWorkspace(ctx: WsContext): Promise<Workspace> {
  const snap = await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get();
  if (!snap.exists) throw new HttpError(404, 'Workspace not found.', 'not_found');
  return snap.data() as Workspace;
}

export async function updateAiSettings(ctx: WsContext, input: AiSettingsInput): Promise<Workspace> {
  assertAdmin(ctx);
  const ws = await loadWorkspace(ctx);
  const patch: Record<string, unknown> = { updatedAt: nowIso(), updatedBy: ctx.uid };
  if (input.aiEnabled !== undefined) patch['settings.aiEnabled'] = input.aiEnabled;
  if (input.aiLimits) {
    const limits = { ...aiLimitsOf(ws), ...Object.fromEntries(Object.entries(input.aiLimits).filter(([, v]) => v !== undefined)) };
    patch['settings.aiLimits'] = limits;
  }
  await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).update(patch);
  await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'workspace.ai_settings', targetId: null, details: input as Record<string, unknown> }).catch(() => undefined);
  return loadWorkspace(ctx);
}

export async function aiUsageReport(ctx: WsContext, month?: string, historyMonths = 6): Promise<AiUsageReport> {
  assertAdmin(ctx);
  const ws = await loadWorkspace(ctx);
  const current = month && /^\d{4}-\d{2}$/.test(month) ? month : usageMonth(new Date(), ws.settings?.timezone || DEFAULT_TIMEZONE);
  // Two equality filters: served by single-field indexes (no composite index needed).
  const snap = await ctx.db.collection(COLLECTIONS.aiUsage).where('workspaceId', '==', ctx.workspaceId).where('month', '==', current).get();
  const monthDocs = snap.docs.map((d) => d.data() as Partial<AiUsageDoc>);
  const earlier = previousMonths(current, historyMonths + 1).slice(1);
  const refs = earlier.map((m) => ctx.db.collection(COLLECTIONS.aiUsage).doc(workspaceUsageId(ctx.workspaceId, m)));
  const totals = refs.length ? await ctx.db.getAll(...refs) : [];
  return buildUsageReport(
    current,
    monthDocs,
    earlier.map((m, i) => ({ month: m, doc: totals[i]?.exists ? (totals[i].data() as Partial<AiUsageDoc>) : null }))
  );
}
