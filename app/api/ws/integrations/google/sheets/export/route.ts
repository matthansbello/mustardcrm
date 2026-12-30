import { NextResponse } from 'next/server';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { DatabaseView } from '@/lib/workspace/shared/types';
import { getWsContext, handle, HttpError, nowIso, readJson, type WsContext } from '@/lib/workspace/server/context';
import { appBaseUrl } from '@/lib/workspace/server/google/env';
import { createSpreadsheet, getSpreadsheet } from '@/lib/workspace/server/google/sheets';
import { nextRunAfter, runSheetsExport, sheetsExportId, type SheetsExportRecord } from '@/lib/workspace/server/google/sheetsExport';
import { spreadsheetIdFrom } from '@/lib/workspace/server/google/sheetsMapping';
import { assertNotGuest, google, loadDatabaseForEdit, loadDatabaseForView, token, toHttpError } from '@/lib/workspace/server/google/workspaceOps';

const viewIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

const bodySchema = z.object({
  viewId: viewIdSchema,
  /** Spreadsheet id or URL; omit/null to create a new spreadsheet. */
  spreadsheet: z.string().max(500).nullish(),
  sheetTitle: z.string().min(1).max(100).optional(),
  frequency: z.enum(['hourly', 'daily', 'weekly']).default('daily'),
  enabled: z.boolean().default(true),
  runNow: z.boolean().default(true),
});

async function loadView(ctx: WsContext, viewId: string): Promise<DatabaseView> {
  const snap = await ctx.db.collection(COLLECTIONS.views).doc(viewId).get();
  const view = snap.exists ? (snap.data() as DatabaseView) : null;
  if (!view || view.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'View not found.', 'not_found');
  return view;
}

function publicRecord(r: SheetsExportRecord, uid: string) {
  return {
    viewId: r.viewId,
    spreadsheetId: r.spreadsheetId,
    spreadsheetUrl: r.spreadsheetUrl,
    sheetTitle: r.sheetTitle,
    frequency: r.frequency,
    enabled: r.enabled,
    lastRunAt: r.lastRunAt,
    nextRunAt: r.nextRunAt,
    lastError: r.lastError,
    lastRowCount: r.lastRowCount,
    isMine: r.ownerUid === uid,
  };
}

/** GET ?viewId — the view's scheduled Sheets export, if any. */
export async function GET(request: Request) {
  return handle('google.sheets.export.get', async () => {
    const ctx = await getWsContext(request);
    const view = await loadView(ctx, viewIdSchema.parse(new URL(request.url).searchParams.get('viewId')));
    await loadDatabaseForView(ctx, view.databaseId);
    const snap = await ctx.db.collection(COLLECTIONS.integrationSecrets).doc(sheetsExportId(view.id)).get();
    return NextResponse.json({ export: snap.exists ? publicRecord(snap.data() as SheetsExportRecord, ctx.uid) : null });
  });
}

/**
 * POST — create or update the scheduled one-way export of a view to a Sheet (edit access on
 * the database). Runs with the caller's Google account; `runNow` exports immediately.
 */
export async function POST(request: Request) {
  return handle('google.sheets.export.set', async () => {
    const ctx = await getWsContext(request);
    assertNotGuest(ctx);
    const input = await readJson(request, (d) => bodySchema.parse(d));
    const view = await loadView(ctx, input.viewId);
    const { database, container } = await loadDatabaseForEdit(ctx, view.databaseId);
    const tok = await token(ctx, 'sheets');
    const ref = ctx.db.collection(COLLECTIONS.integrationSecrets).doc(sheetsExportId(view.id));
    const existing = (await ref.get()).data() as SheetsExportRecord | undefined;
    const sheetTitle = (input.sheetTitle || existing?.sheetTitle || view.name || 'Export').replace(/[[\]*?/\\:]/g, ' ').trim().slice(0, 100) || 'Export';

    let spreadsheetId: string;
    let spreadsheetUrl: string;
    if (input.spreadsheet) {
      const id = spreadsheetIdFrom(input.spreadsheet);
      if (!id) throw new HttpError(400, 'Paste a Google Sheets link.', 'bad_request');
      const info = await google(() => getSpreadsheet(tok, id));
      spreadsheetId = info.spreadsheetId;
      spreadsheetUrl = info.url;
    } else if (existing && input.spreadsheet === undefined) {
      spreadsheetId = existing.spreadsheetId;
      spreadsheetUrl = existing.spreadsheetUrl;
    } else {
      const info = await google(() => createSpreadsheet(tok, `${database.title || 'Database'} – ${view.name}`, sheetTitle));
      spreadsheetId = info.spreadsheetId;
      spreadsheetUrl = info.url;
    }

    const now = nowIso();
    const record: SheetsExportRecord = {
      kind: 'sheets_export',
      id: ref.id,
      workspaceId: ctx.workspaceId,
      databaseId: database.id,
      viewId: view.id,
      containerPageId: container.id,
      ownerUid: ctx.uid,
      spreadsheetId,
      spreadsheetUrl,
      sheetTitle,
      frequency: input.frequency,
      enabled: input.enabled,
      nextRunAt: input.runNow ? now : nextRunAfter(input.frequency),
      lastRunAt: existing?.lastRunAt ?? null,
      lastError: null,
      lastRowCount: existing?.lastRowCount ?? null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    await ref.set(record);
    let ran: number | null = null;
    let runError: string | null = null;
    if (input.runNow && input.enabled) {
      try {
        ran = await runSheetsExport(ctx.db, record, appBaseUrl());
      } catch (err) {
        const mapped = toHttpError(err);
        runError = mapped instanceof Error ? mapped.message : 'The export failed.';
      }
    }
    const fresh = (await ref.get()).data() as SheetsExportRecord;
    return NextResponse.json({ export: publicRecord(fresh, ctx.uid), rows: ran, error: runError });
  });
}

/** DELETE ?viewId — stop the export (the spreadsheet is left as it is). */
export async function DELETE(request: Request) {
  return handle('google.sheets.export.delete', async () => {
    const ctx = await getWsContext(request);
    const view = await loadView(ctx, viewIdSchema.parse(new URL(request.url).searchParams.get('viewId')));
    const ref = ctx.db.collection(COLLECTIONS.integrationSecrets).doc(sheetsExportId(view.id));
    const existing = (await ref.get()).data() as SheetsExportRecord | undefined;
    if (!existing) return NextResponse.json({ ok: true });
    // Its owner can always stop it; otherwise database editors can.
    if (existing.ownerUid !== ctx.uid) await loadDatabaseForEdit(ctx, view.databaseId);
    await ref.delete();
    return NextResponse.json({ ok: true });
  });
}
