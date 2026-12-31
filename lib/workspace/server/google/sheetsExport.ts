/**
 * Scheduled one-way export of a database view to a Google Sheet (notionprd.md §8.3).
 * The settings live server-side in ws_secrets_integrations/sheetsExport_{viewId}; each run
 * uses the owner's Google token and re-checks that the owner can still see the database.
 * Framework-free.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../shared/config';
import { canView, principalsFor } from '../../shared/permissions';
import { makeContext, runQuery } from '../../shared/query';
import { cachedFormulaRow, formulaQuerySchema, withCachedFormulas } from '../../shared/formula/apply';
import { safeTimeZone } from '../../shared/query/dates';
import type { Database, DatabaseView, Page, RowRecord, WorkspaceMember } from '../../shared/types';
import { rowUrl } from './calendarSync';
import { rowsForSheet } from './sheetsMapping';
import { ensureTab, replaceTabValues } from './sheets';
import { touchIntegration } from './store';
import { getAccessToken } from './tokens';

export type ExportFrequency = 'hourly' | 'daily' | 'weekly';

export interface SheetsExportRecord {
  kind: 'sheets_export';
  id: string;
  workspaceId: string;
  databaseId: string;
  viewId: string;
  containerPageId: string;
  ownerUid: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTitle: string;
  frequency: ExportFrequency;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  lastRowCount: number | null;
  createdAt: string;
  updatedAt: string;
}

export const sheetsExportId = (viewId: string) => `sheetsExport_${viewId}`;
export const MAX_EXPORT_ROWS = 5000;

const STEP: Record<ExportFrequency, number> = { hourly: 3600_000, daily: 86_400_000, weekly: 7 * 86_400_000 };

export function nextRunAfter(frequency: ExportFrequency, from = Date.now()): string {
  return new Date(from + STEP[frequency]).toISOString();
}

export class ExportError extends Error {}

/** Run one export now. Returns the number of rows written. */
export async function runSheetsExport(db: Firestore, record: SheetsExportRecord, appUrl: string): Promise<number> {
  const ref = db.collection(COLLECTIONS.integrationSecrets).doc(record.id);
  try {
    const [memberSnap, pageSnap, viewSnap, dbSnap, wsSnap] = await Promise.all([
      db.collection(COLLECTIONS.members).doc(`${record.workspaceId}_${record.ownerUid}`).get(),
      db.collection(COLLECTIONS.pages).doc(record.containerPageId).get(),
      db.collection(COLLECTIONS.views).doc(record.viewId).get(),
      db.collection(COLLECTIONS.databases).doc(record.databaseId).get(),
      db.collection(COLLECTIONS.workspaces).doc(record.workspaceId).get(),
    ]);
    const member = memberSnap.exists ? (memberSnap.data() as WorkspaceMember) : null;
    if (!member || member.status !== 'active') throw new ExportError('The export’s owner is no longer an active member.');
    if (!pageSnap.exists || !viewSnap.exists || !dbSnap.exists) throw new ExportError('The database or view no longer exists.');
    const container = pageSnap.data() as Page;
    if (container.deletedAt) throw new ExportError('The database is in the trash.');
    // The owner's access is re-checked on every run: losing access stops the export.
    if (!canView(container, principalsFor(record.ownerUid, record.workspaceId, member.role, member.teamspaceIds))) {
      throw new ExportError('The export’s owner no longer has access to this database.');
    }
    const view = viewSnap.data() as DatabaseView;
    const database = dbSnap.data() as Database;
    if (view.databaseId !== database.id) throw new ExportError('The view no longer belongs to this database.');

    const rowsSnap = await db.collection(COLLECTIONS.pages).where('databaseId', '==', database.id).limit(MAX_EXPORT_ROWS + 500).get();
    const pages = rowsSnap.docs.map((d) => d.data() as Page).filter((p) => !p.deletedAt && !p.isTemplate);
    // Formula columns export the server-cached values (computed.formulas).
    const querySchema = formulaQuerySchema(database.properties);
    const rows: RowRecord[] = pages.map((p) => ({
      id: p.id,
      title: p.title,
      properties: withCachedFormulas(p.properties, p.computed),
      createdAt: p.createdAt,
      createdBy: p.createdBy,
      lastEditedAt: p.lastEditedAt,
      lastEditedBy: p.lastEditedBy,
      rowNumber: p.rowNumber,
      sortKey: p.sortKey,
    }));

    const membersSnap = await db.collection(COLLECTIONS.members).where('workspaceId', '==', record.workspaceId).limit(2000).get();
    const names = new Map<string, string>();
    membersSnap.docs.forEach((d) => {
      const m = d.data() as WorkspaceMember;
      names.set(m.uid, m.displayName || m.email);
    });
    const titles = new Map(pages.map((p) => [p.id, p.title || 'Untitled']));
    const timezone = safeTimeZone((wsSnap.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE);
    const ctx = makeContext({ currentUserId: record.ownerUid, timezone, userName: (u) => names.get(u) || 'Former member', pageTitle: (id) => titles.get(id) });

    const queryRows = rows.map((r) => cachedFormulaRow(r, database.properties, querySchema));
    const ordered = runQuery({ rows: queryRows, schema: querySchema, filter: view.filter, sorts: view.sorts, ctx }).slice(0, MAX_EXPORT_ROWS);
    const visible = (view.visibleProperties?.length ? view.visibleProperties : database.propertyOrder).filter((id) => database.properties[id]);
    const columns = [database.titlePropertyId, ...visible.filter((id) => id !== database.titlePropertyId)];
    const values = rowsForSheet(ordered, querySchema, columns, ctx);
    values[0].push('Link');
    ordered.forEach((r, i) => values[i + 1].push(rowUrl(appUrl, record.workspaceId, r.id)));

    const token = await getAccessToken(db, record.ownerUid, 'sheets');
    await ensureTab(token, record.spreadsheetId, record.sheetTitle);
    await replaceTabValues(token, record.spreadsheetId, record.sheetTitle, values);

    const now = new Date().toISOString();
    await ref.set({ lastRunAt: now, lastError: null, lastRowCount: ordered.length, nextRunAt: nextRunAfter(record.frequency), updatedAt: now }, { merge: true });
    await touchIntegration(db, record.ownerUid);
    return ordered.length;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    // Try again at the next slot; the error is shown in settings.
    await ref.set({ lastError: message, nextRunAt: nextRunAfter(record.frequency), updatedAt: new Date().toISOString() }, { merge: true }).catch(() => undefined);
    throw err;
  }
}

/** Scheduled: run every export that is due. */
export async function runDueSheetsExports(db: Firestore, appUrl: string, now = Date.now()): Promise<{ ran: number; failed: number }> {
  const snap = await db.collection(COLLECTIONS.integrationSecrets).where('kind', '==', 'sheets_export').limit(1000).get();
  let ran = 0;
  let failed = 0;
  for (const d of snap.docs) {
    const rec = d.data() as SheetsExportRecord;
    if (!rec.enabled || (rec.nextRunAt && Date.parse(rec.nextRunAt) > now)) continue;
    try {
      await runSheetsExport(db, rec, appUrl);
      ran++;
    } catch {
      failed++;
    }
  }
  return { ran, failed };
}
