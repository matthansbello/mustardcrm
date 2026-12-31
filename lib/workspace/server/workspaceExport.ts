import 'server-only';
import { zipSync, strToU8 } from 'fflate';
import { readSnapshot } from '@/lib/workspace/core/snapshot';
import { recordAudit } from '@/lib/workspace/core/records';
import { APP_NAME, COLLECTIONS, DEFAULT_TIMEZONE } from '@/lib/workspace/shared/config';
import type { WorkspaceExportJob } from '@/lib/workspace/shared/importExport';
import { newId } from '@/lib/workspace/shared/ids';
import { blocksToMarkdown, escapeText, stateToMdBlocks } from '@/lib/workspace/shared/markdown';
import { canView, isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';
import { compareKeys } from '@/lib/workspace/shared/sortKey';
import type { Database, Page, PropertyDef, RowRecord, Teamspace, Workspace, WorkspaceMember } from '@/lib/workspace/shared/types';
import { wsBucket } from './content';
import { HttpError, nowIso, type WsContext } from './context';
import { contentDisposition } from './exports';
import { rowUrl } from './google/calendarSync';
import { appBaseUrl } from './google/env';
import { cellText, rowsToDataCsv } from './import/csv';

/**
 * Workspace export ZIP for admins (notionprd.md §9.3), built server-side in the request:
 *
 *   <Teamspace name>/<Page>.md          page content (Markdown), `# Title` first
 *   <Teamspace name>/<Page>/…            its sub-pages, and inline databases as CSV
 *   <Section>/<Database>.csv            full-page databases: one row per line (values, not display text)
 *   <Section>/<Database>/<Row>.md        rows that have content or sub-pages (`Property: value` lines first)
 *   Private/, Shared with me/           pages outside teamspaces / whose parent isn't exported
 *
 * Only pages the admin can view are included (admins don't see other people's private
 * pages). Links between exported pages are relative, so the ZIP re-imports with links intact
 * (the importer reads this layout like a Notion export). Job state lives in ws_exports
 * (server-only); the file is in Storage under exports/ (no client access) and is downloaded
 * through a 10-minute signed URL. Files expire after 7 days.
 */

/** Pages + rows the export reads at most (one synchronous request). */
const MAX_ITEMS = 20_000;
const EXPIRY_DAYS = 7;
const STALE_RUNNING_MS = 15 * 60 * 1000;
const exportsCol = (ctx: WsContext) => ctx.db.collection(COLLECTIONS.exports);

function assertAdmin(ctx: WsContext) {
  if (!isWorkspaceAdmin(ctx.member?.role)) throw new HttpError(403, 'Only workspace admins can export the workspace.', 'forbidden');
}

const safeName = (title: string) =>
  (title || 'Untitled').replace(/[\\/:*?"<>|#%\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '') || 'Untitled';

/** Relative link from a file's folder to another archive path, URL-encoded per segment. */
export function relativeLink(fromFile: string, toFile: string): string {
  const from = fromFile.split('/').slice(0, -1);
  const to = toFile.split('/');
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...Array(from.length - i).fill('..'), ...to.slice(i)].map((s) => (s === '..' ? s : encodeURIComponent(s))).join('/');
}

async function readablePages(ctx: WsContext): Promise<Page[]> {
  const byId = new Map<string, Page>();
  await Promise.all(
    ctx.principals.map(async (principal) => {
      const snap = await ctx.db
        .collection(COLLECTIONS.pages)
        .where('workspaceId', '==', ctx.workspaceId)
        .where('aclReaders', 'array-contains', principal)
        .orderBy('lastEditedAt', 'desc')
        .limit(MAX_ITEMS + 1)
        .get();
      snap.docs.forEach((d) => byId.set(d.id, { ...(d.data() as Page), id: d.id }));
    })
  );
  return [...byId.values()].filter((p) => !p.deletedAt && !p.workspaceTemplateId && canView(p, ctx.principals));
}

async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}

function toRecord(p: Page): RowRecord {
  return { id: p.id, title: p.title, properties: p.properties || {}, createdAt: p.createdAt, createdBy: p.createdBy, lastEditedAt: p.lastEditedAt, lastEditedBy: p.lastEditedBy, rowNumber: p.rowNumber, sortKey: p.sortKey };
}

const exportable = (prop: PropertyDef | undefined): prop is PropertyDef => !!prop && prop.type !== 'button' && prop.type !== 'formula' && prop.type !== 'rollup';

export async function buildWorkspaceZip(ctx: WsContext): Promise<{ zip: Uint8Array; pages: number; databases: number }> {
  const all = await readablePages(ctx);
  if (all.length > MAX_ITEMS) throw new HttpError(413, `The workspace has more than ${MAX_ITEMS} pages and rows you can see, too many for one export.`, 'too_large');
  const pages = all.filter((p) => !p.databaseId);
  const rowsByDb = new Map<string, Page[]>();
  for (const p of all) if (p.databaseId && !p.isTemplate) rowsByDb.set(p.databaseId, [...(rowsByDb.get(p.databaseId) || []), p]);
  const byId = new Map(all.map((p) => [p.id, p] as const));

  // Databases hosted by exported pages.
  const databases: Database[] = [];
  const pageIds = pages.map((p) => p.id);
  for (let i = 0; i < pageIds.length; i += 30) {
    const snap = await ctx.db.collection(COLLECTIONS.databases).where('containerPageId', 'in', pageIds.slice(i, i + 30)).get();
    snap.docs.forEach((d) => databases.push(d.data() as Database));
  }
  const dbById = new Map(databases.map((d) => [d.id, d] as const));
  const inlineDbs = new Map<string, Database[]>();
  for (const d of databases) if (d.inline) inlineDbs.set(d.containerPageId, [...(inlineDbs.get(d.containerPageId) || []), d]);

  const [membersSnap, teamspacesSnap, wsSnap] = await Promise.all([
    ctx.db.collection(COLLECTIONS.members).where('workspaceId', '==', ctx.workspaceId).get(),
    ctx.db.collection(COLLECTIONS.teamspaces).where('workspaceId', '==', ctx.workspaceId).get(),
    ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get(),
  ]);
  const names = new Map(membersSnap.docs.map((d) => [String(d.get('uid')), (d.data() as WorkspaceMember).displayName || (d.data() as WorkspaceMember).email] as const));
  const teamspaces = new Map(teamspacesSnap.docs.map((d) => [d.id, d.data() as Teamspace] as const));
  const timezone = (wsSnap.data() as Workspace | undefined)?.settings?.timezone || DEFAULT_TIMEZONE;
  const valueCtx = { timezone, userName: (u: string) => names.get(u) || 'Former member', pageTitle: (id: string) => byId.get(id)?.title || 'Untitled' };

  // --- Paths --------------------------------------------------------------------------------
  const used = new Map<string, Set<string>>(); // folder → names taken
  const unique = (dir: string, name: string, ext: string) => {
    const taken = used.get(dir) || new Set<string>();
    used.set(dir, taken);
    let n = 1;
    let candidate = name;
    while (taken.has(`${candidate}${ext}`.toLowerCase()) || taken.has(candidate.toLowerCase())) candidate = `${name} (${++n})`;
    taken.add(`${candidate}${ext}`.toLowerCase());
    taken.add(candidate.toLowerCase());
    return candidate;
  };
  const filePath = new Map<string, string>(); // page id → .md / .csv path
  const dbCsv = new Map<string, string>(); // database id → .csv path
  const mdJobs: { page: Page; path: string; row?: Database }[] = [];
  const children = new Map<string, Page[]>();
  for (const p of pages) {
    if (p.parentType === 'page' && p.parentId && byId.has(p.parentId)) children.set(p.parentId, [...(children.get(p.parentId) || []), p]);
  }
  const sorted = (list: Page[]) => [...list].sort((a, b) => compareKeys(a.sortKey || '', b.sortKey || ''));
  const hasContent = (p: Page) => !!(p.plainTextPreview || '').trim() || (p.linkedPageIds || []).length > 0;

  const placeDatabase = (database: Database, dir: string, name: string) => {
    const csv = `${dir}/${name}.csv`;
    dbCsv.set(database.id, csv);
    const rowsDir = `${dir}/${name}`;
    for (const row of sorted(rowsByDb.get(database.id) || [])) {
      const kids = children.get(row.id) || [];
      if (!hasContent(row) && !kids.length) continue;
      const rowName = unique(rowsDir, safeName(row.title), '.md');
      filePath.set(row.id, `${rowsDir}/${rowName}.md`);
      mdJobs.push({ page: row, path: `${rowsDir}/${rowName}.md`, row: database });
      for (const k of sorted(kids)) place(k, `${rowsDir}/${rowName}`);
    }
  };

  const place = (page: Page, dir: string) => {
    const name = unique(dir, safeName(page.title), page.isDatabaseContainer ? '.csv' : '.md');
    const sub = `${dir}/${name}`;
    if (page.isDatabaseContainer && page.containedDatabaseId && dbById.has(page.containedDatabaseId)) {
      filePath.set(page.id, `${dir}/${name}.csv`);
      placeDatabase(dbById.get(page.containedDatabaseId)!, dir, name);
    } else {
      filePath.set(page.id, `${dir}/${name}.md`);
      mdJobs.push({ page, path: `${dir}/${name}.md` });
    }
    for (const d of inlineDbs.get(page.id) || []) placeDatabase(d, sub, unique(sub, safeName(d.title || 'Untitled database'), '.csv'));
    for (const k of sorted(children.get(page.id) || [])) place(k, sub);
  };

  const roots = sorted(pages.filter((p) => !(p.parentType === 'page' && p.parentId && byId.has(p.parentId))));
  for (const root of roots) {
    let section = 'Shared with me';
    if (root.parentType === 'teamspace' && root.teamspaceId) section = safeName(teamspaces.get(root.teamspaceId)?.name || 'Teamspace');
    else if (root.parentType === 'workspace') section = root.createdBy === ctx.uid ? 'Private' : `Private – ${safeName(names.get(root.createdBy) || 'member')}`;
    place(root, section);
  }

  // --- Files ----------------------------------------------------------------------------------
  const base = appBaseUrl();
  const files: Record<string, Uint8Array> = {};
  for (const database of databases) {
    const csv = dbCsv.get(database.id);
    if (!csv) continue;
    const order = database.propertyOrder.filter((id) => exportable(database.properties[id]));
    const rows = sorted(rowsByDb.get(database.id) || []).map(toRecord);
    files[csv] = strToU8(`\ufeff${rowsToDataCsv(rows, database.properties, order, valueCtx)}`);
  }

  await runLimited(mdJobs, 8, async ({ page, path, row }) => {
    let state: Uint8Array = new Uint8Array();
    try {
      state = (await readSnapshot(wsBucket(ctx), page.id)).state;
    } catch (err) {
      console.error(JSON.stringify({ severity: 'WARNING', scope: 'ws', label: 'export.snapshot', pageId: page.id, message: String(err) }));
    }
    const body = blocksToMarkdown(stateToMdBlocks(state), {
      pageHref: (id) => (filePath.has(id) ? relativeLink(path, filePath.get(id)!) : rowUrl(base, ctx.workspaceId, id)),
      pageTitle: (id) => byId.get(id)?.title || 'Linked page',
      database: (id) => {
        const csv = dbCsv.get(id);
        const title = escapeText(dbById.get(id)?.title || 'Untitled database');
        return csv ? `[${title}](${relativeLink(path, csv)})` : null;
      },
    });
    const parts = [`# ${escapeText(page.title || 'Untitled')}`];
    if (row) {
      const lines = row.propertyOrder
        .map((id) => row.properties[id])
        .filter((p): p is PropertyDef => exportable(p) && p.type !== 'title')
        .map((p) => ({ p, v: cellText(toRecord(page), p, valueCtx) }))
        .filter(({ p, v }) => v && !(p.type === 'checkbox' && v === 'No'))
        .map(({ p, v }) => `${p.name}: ${v}`.replace(/\n/g, ' '));
      if (lines.length) parts.push(lines.join('\n'));
    }
    if (body) parts.push(body);
    files[path] = strToU8(`${parts.join('\n\n')}\n`);
  });

  files['README.txt'] = strToU8(
    [
      `${APP_NAME} export – ${new Date().toISOString()}`,
      '',
      'Pages are Markdown files; a page’s sub-pages are in the folder with the same name.',
      'Databases are CSV files (one row per line); rows with content are Markdown files in the database’s folder.',
      'Links between pages are relative. Import this ZIP back with Import → Markdown / Notion ZIP.',
      'Images and files stay at their workspace URLs (signed links that keep working while the files exist).',
    ].join('\n')
  );
  return { zip: zipSync(files, { level: 6 }), pages: mdJobs.length, databases: dbCsv.size };
}

function jobView(job: WorkspaceExportJob): WorkspaceExportJob {
  if (job.status === 'running' && Date.now() - new Date(job.createdAt).getTime() > STALE_RUNNING_MS) {
    return { ...job, status: 'failed', error: job.error || 'The export didn’t finish.' };
  }
  return job;
}

export async function listExports(ctx: WsContext): Promise<WorkspaceExportJob[]> {
  assertAdmin(ctx);
  // Own exports only: a ZIP holds every page its creator can view, including their private
  // pages, so another admin must never see or download it.
  const snap = await exportsCol(ctx).where('workspaceId', '==', ctx.workspaceId).where('createdBy', '==', ctx.uid).limit(100).get();
  const now = Date.now();
  const jobs = snap.docs.map((d) => d.data() as WorkspaceExportJob);
  // Lazy clean-up of expired files.
  await Promise.all(
    jobs
      .filter((j) => new Date(j.expiresAt).getTime() < now)
      .map(async (j) => {
        if (j.storagePath) await wsBucket(ctx).file(j.storagePath).delete({ ignoreNotFound: true }).catch(() => undefined);
        await exportsCol(ctx).doc(j.id).delete().catch(() => undefined);
      })
  );
  return jobs
    .filter((j) => new Date(j.expiresAt).getTime() >= now)
    .map(jobView)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 10);
}

export async function runWorkspaceExport(ctx: WsContext): Promise<WorkspaceExportJob> {
  assertAdmin(ctx);
  const recent = await listExports(ctx);
  if (recent.some((j) => j.status === 'running' && j.createdBy === ctx.uid)) throw new HttpError(409, 'An export is already running. Wait for it to finish.', 'busy');

  const id = newId();
  const now = nowIso();
  const job: WorkspaceExportJob = {
    id,
    workspaceId: ctx.workspaceId,
    status: 'running',
    createdBy: ctx.uid,
    createdAt: now,
    finishedAt: null,
    storagePath: null,
    bytes: 0,
    pages: 0,
    databases: 0,
    error: null,
    expiresAt: new Date(Date.now() + EXPIRY_DAYS * 86_400_000).toISOString(),
  };
  await exportsCol(ctx).doc(id).set(job);
  try {
    const { zip, pages, databases } = await buildWorkspaceZip(ctx);
    const storagePath = `exports/${ctx.workspaceId}/${id}.zip`;
    await wsBucket(ctx).file(storagePath).save(Buffer.from(zip), { resumable: false, contentType: 'application/zip', metadata: { cacheControl: 'private, no-store' } });
    const done: WorkspaceExportJob = { ...job, status: 'done', finishedAt: nowIso(), storagePath, bytes: zip.byteLength, pages, databases };
    await exportsCol(ctx).doc(id).set(done);
    await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'workspace.exported', targetId: null, details: { exportId: id, pages, databases, bytes: zip.byteLength } }).catch(() => undefined);
    return done;
  } catch (err) {
    const message = err instanceof HttpError ? err.message : 'The export failed. Please try again.';
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'export.workspace', exportId: id, message: err instanceof Error ? err.message : String(err) }));
    await exportsCol(ctx).doc(id).set({ ...job, status: 'failed', finishedAt: nowIso(), error: message }).catch(() => undefined);
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, message, 'export_failed');
  }
}

/** Short-lived signed download URL for a finished export (admins only). */
export async function exportDownloadUrl(ctx: WsContext, exportId: string): Promise<string> {
  assertAdmin(ctx);
  const snap = await exportsCol(ctx).doc(exportId).get();
  const job = snap.data() as WorkspaceExportJob | undefined;
  if (!job || job.workspaceId !== ctx.workspaceId || job.createdBy !== ctx.uid || job.status !== 'done' || !job.storagePath || new Date(job.expiresAt).getTime() < Date.now()) {
    throw new HttpError(404, 'That export isn’t available any more.', 'not_found');
  }
  try {
    const [url] = await wsBucket(ctx)
      .file(job.storagePath)
      .getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + 10 * 60 * 1000,
        responseDisposition: contentDisposition(`workspace-export-${job.createdAt.slice(0, 10)}.zip`),
      });
    return url;
  } catch (err) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'export.signedUrl', exportId, message: String(err) }));
    throw new HttpError(503, 'The server can’t create download links (its service account can’t sign URLs).', 'signing_unavailable');
  }
}
