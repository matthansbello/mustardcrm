import { NextResponse } from 'next/server';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';
import type { Database, GoogleFeature } from '@/lib/workspace/shared/types';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listSyncRecords } from '@/lib/workspace/server/google/calendarSync';
import { encryptionStatus } from '@/lib/workspace/server/google/crypto';
import { calendarWebhookUrl, googleOAuthConfig, pickerConfig } from '@/lib/workspace/server/google/env';
import { GOOGLE_FEATURES, hasFeatureScopes } from '@/lib/workspace/server/google/scopes';
import type { SheetsExportRecord } from '@/lib/workspace/server/google/sheetsExport';
import { loadIntegration } from '@/lib/workspace/server/google/store';

/**
 * GET /api/ws/integrations/google/status — the caller's Google connection (account, granted
 * scopes per feature, last sync, errors), server configuration, and the calendar syncs and
 * Sheets exports that run on their account. Never returns tokens.
 */
export async function GET(request: Request) {
  return handle('google.status', async () => {
    const ctx = await getWsContext(request);
    const integration = await loadIntegration(ctx.db, ctx.uid);
    const enc = encryptionStatus();
    const features = Object.fromEntries(
      GOOGLE_FEATURES.map((f) => {
        const granted = !!integration && integration.status !== 'revoked' && hasFeatureScopes(integration.scopes, f);
        return [f, { granted, enabled: granted && integration!.features.includes(f) }];
      })
    ) as Record<GoogleFeature, { granted: boolean; enabled: boolean }>;

    const mine = (await listSyncRecords(ctx.db)).filter((r) => r.config.ownerUid === ctx.uid && r.workspaceId === ctx.workspaceId);
    const exportsSnap = await ctx.db.collection(COLLECTIONS.integrationSecrets).where('kind', '==', 'sheets_export').where('ownerUid', '==', ctx.uid).limit(100).get();
    const exports = exportsSnap.docs.map((d) => d.data() as SheetsExportRecord);
    const dbIds = [...new Set([...mine.map((r) => r.databaseId), ...exports.map((e) => e.databaseId)])].slice(0, 100);
    const dbs = new Map<string, Database>();
    if (dbIds.length) {
      (await ctx.db.getAll(...dbIds.map((id) => ctx.db.collection(COLLECTIONS.databases).doc(id)))).forEach((s) => s.exists && dbs.set(s.id, s.data() as Database));
    }

    return NextResponse.json({
      configured: {
        oauth: !!googleOAuthConfig(),
        encryption: enc.mode,
        encryptionError: enc.error,
        picker: !!pickerConfig(),
        calendarPush: !!calendarWebhookUrl(),
      },
      isAdmin: isWorkspaceAdmin(ctx.member?.role),
      integration: integration && integration.status !== 'revoked' ? integration : integration ? { ...integration, scopes: [], features: [] } : null,
      features,
      calendarSyncs: mine.map((r) => ({
        databaseId: r.databaseId,
        propertyId: r.propertyId,
        containerPageId: r.containerPageId,
        databaseTitle: dbs.get(r.databaseId)?.title || 'Database',
        propertyName: dbs.get(r.databaseId)?.properties[r.propertyId]?.name || 'Date',
        calendarName: r.config.calendarName || r.config.calendarId,
        direction: r.config.direction,
        enabled: r.config.enabled,
        lastSyncAt: r.lastSyncAt,
        lastError: r.lastError,
      })),
      sheetsExports: exports.map((e) => ({
        viewId: e.viewId,
        databaseId: e.databaseId,
        containerPageId: e.containerPageId,
        databaseTitle: dbs.get(e.databaseId)?.title || 'Database',
        spreadsheetUrl: e.spreadsheetUrl,
        sheetTitle: e.sheetTitle,
        frequency: e.frequency,
        enabled: e.enabled,
        lastRunAt: e.lastRunAt,
        lastError: e.lastError,
        lastRowCount: e.lastRowCount,
      })),
    });
  });
}
