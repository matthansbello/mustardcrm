import 'server-only';
import { FieldPath } from 'firebase-admin/firestore';
import { afterContentSaved } from '@/lib/workspace/core/afterSave';
import { coreEnvFromProcess, recordAudit } from '@/lib/workspace/core/records';
import { COLLECTIONS, MAX_UPLOAD_BYTES, uploadFolder } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import { canEdit, isWorkspaceAdmin, teamspaceToken } from '@/lib/workspace/shared/permissions';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Database, FileValue, Page, Teamspace } from '@/lib/workspace/shared/types';
import { mergeUpdate, wsBucket } from '../content';
import { HttpError, nowIso, type WsContext } from '../context';
import { assertCanEdit, assertCanView, createPage, createRows, loadPage } from '../pages';
import { blocksToYUpdate, walkBlocks, type ImportedBlock } from './blocks';
import { getEvent } from './calendar';
import { meetLink } from './calendarMapping';
import { EncryptionConfigError } from './crypto';
import { googleDocToBlocks } from './docsImport';
import { deleteFile, downloadContentUri, exportFile, getFileMetadata, getGoogleDoc, GOOGLE_DOC_MIME, uploadFile, uploadHtmlAsGoogleDoc, type DriveFileMeta } from './drive';
import { appBaseUrl } from './env';
import { buildMimeMessage, sendGmail } from './gmail';
import { GoogleApiError } from './http';
import { renderPage } from './pageRender';
import { buildSchema, detectColumns, sheetRowsToRows, type DetectedColumn } from './sheetsMapping';
import { getSpreadsheet, getTabValues } from './sheets';
import { touchIntegration } from './store';
import { getAccessToken, GoogleNotConnectedError } from './tokens';
import type { GoogleFeature } from '@/lib/workspace/shared/types';

/**
 * Next.js-side Google operations that need the caller's workspace context (permission
 * checks, page creation). Everything Google-specific is in the framework-free modules next
 * to this file.
 */

/** Map Google / config errors to HttpError for route handlers. */
export function toHttpError(err: unknown): unknown {
  if (err instanceof GoogleNotConnectedError) return new HttpError(409, err.message, err.code);
  if (err instanceof EncryptionConfigError) return new HttpError(503, err.message, err.code);
  if (err instanceof GoogleApiError) {
    if (err.status === 401) return new HttpError(409, 'Google rejected the request. Reconnect Google in Settings → Integrations.', 'google_reconnect');
    if (err.status === 403) return new HttpError(403, `Google refused: ${err.message}`, 'google_forbidden');
    if (err.status === 404) return new HttpError(404, 'Google couldn’t find that file, or this app hasn’t been given access to it. Pick it with the Google picker.', 'google_not_found');
    if (err.status === 429) return new HttpError(429, 'Google is rate-limiting requests. Try again in a minute.', 'google_rate_limited');
    return new HttpError(502, `Google returned an error: ${err.message}`, 'google_error');
  }
  return err;
}

/** Run `fn`, translating Google errors. */
export async function google<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toHttpError(err);
  }
}

export function token(ctx: WsContext, feature: GoogleFeature, downscope?: string[]): Promise<string> {
  return google(() => getAccessToken(ctx.db, ctx.uid, feature, { downscope }));
}

export function assertNotGuest(ctx: WsContext) {
  if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t use Google integrations.', 'forbidden');
}

/** Database + its container page, requiring edit access. */
export async function loadDatabaseForEdit(ctx: WsContext, databaseId: string): Promise<{ database: Database; container: Page }> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.exists ? (snap.data() as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const container = await loadPage(ctx, database.containerPageId);
  assertCanEdit(ctx, container);
  return { database, container };
}

export async function loadDatabaseForView(ctx: WsContext, databaseId: string): Promise<{ database: Database; container: Page }> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.exists ? (snap.data() as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const container = await loadPage(ctx, database.containerPageId);
  assertCanView(ctx, container);
  return { database, container };
}

/** Workspace admins, or (for scoped webhooks) teamspace members / database editors. */
export async function assertCanManageWebhook(ctx: WsContext, scope: { teamspaceId: string | null; databaseId: string | null }): Promise<void> {
  if (isWorkspaceAdmin(ctx.member?.role)) return;
  assertNotGuest(ctx);
  if (scope.databaseId) {
    await loadDatabaseForEdit(ctx, scope.databaseId);
    return;
  }
  if (scope.teamspaceId) {
    const snap = await ctx.db.collection(COLLECTIONS.teamspaces).doc(scope.teamspaceId).get();
    const ts = snap.exists ? (snap.data() as Teamspace) : null;
    if (!ts || ts.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Teamspace not found.', 'not_found');
    const isOwner = (ts.ownerIds || []).includes(ctx.uid);
    const isMember = ctx.principals.includes(teamspaceToken(ts.id));
    // Editors of the teamspace: its owners, or members when pages default to "can edit".
    if (isOwner || (isMember && (ts.defaultPageRole === 'can_edit' || ts.defaultPageRole === 'full_access'))) return;
    throw new HttpError(403, `Only ${ts.name}’s owners and editors can manage its Google Chat webhooks.`, 'forbidden');
  }
  throw new HttpError(403, 'Only workspace admins can add workspace-wide Google Chat webhooks.', 'forbidden');
}

/** Write content blocks into a brand-new page and refresh its derived data. */
async function writeContent(ctx: WsContext, page: Page, blocks: ImportedBlock[]) {
  const { doc, state, changed } = await mergeUpdate(ctx, page.id, blocksToYUpdate(blocks));
  if (changed) await afterContentSaved(coreEnvFromProcess(ctx.db), wsBucket(ctx), { page, uid: ctx.uid, doc, state });
}

/** Copy an image into the page's Storage folder; returns a download URL. */
async function storeImage(ctx: WsContext, page: Page, bytes: Uint8Array, contentType: string): Promise<string> {
  const ext = (contentType.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'png';
  const path = `${uploadFolder(ctx.workspaceId, page.id)}/${newId(12)}-imported.${ext}`;
  const downloadToken = crypto.randomUUID();
  const bucket = wsBucket(ctx);
  await bucket.file(path).save(Buffer.from(bytes), {
    resumable: false,
    contentType,
    metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken }, cacheControl: 'private, max-age=3600' },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${downloadToken}`;
}

// ---------------------------------------------------------------------------
// Docs import
// ---------------------------------------------------------------------------

export async function importGoogleDoc(ctx: WsContext, input: { fileId: string; parent: ParentRef }): Promise<{ page: Page; imageCount: number; skippedImages: number }> {
  assertNotGuest(ctx);
  const tok = await token(ctx, 'drive');
  const meta = await google(() => getFileMetadata(tok, input.fileId));
  if (meta.mimeType !== GOOGLE_DOC_MIME) throw new HttpError(400, 'That file isn’t a Google Doc.', 'bad_request');
  const gdoc = await google(() => getGoogleDoc(tok, input.fileId));
  const converted = googleDocToBlocks(gdoc);

  const { page } = await createPage(ctx, { parent: input.parent, kind: 'page', title: converted.title || meta.name, icon: { type: 'emoji', value: '📄' } });
  if (!page) throw new HttpError(500, 'Could not create the page.', 'internal');

  // Google's image URLs expire after ~30 minutes: copy images into the workspace bucket.
  let skipped = 0;
  const images: ImportedBlock[] = [];
  walkBlocks(converted.blocks, (b) => b.type === 'image' && images.push(b));
  for (const img of images.slice(0, 100)) {
    const url = String(img.props?.url || '');
    try {
      const got = url ? await downloadContentUri(url, MAX_UPLOAD_BYTES) : null;
      if (!got) throw new Error('unavailable');
      img.props = { ...img.props, url: await storeImage(ctx, page, got.bytes, got.contentType), name: 'Imported image' };
    } catch {
      skipped++;
      img.type = 'paragraph';
      img.content = [{ text: '[Image from the Google Doc could not be copied]', styles: { italic: true } }];
      img.props = {};
    }
  }
  if (images.length > 100) skipped += images.length - 100;
  await writeContent(ctx, page, converted.blocks);
  await touchIntegration(ctx.db, ctx.uid);
  return { page, imageCount: images.length, skippedImages: skipped };
}

// ---------------------------------------------------------------------------
// Sheets import
// ---------------------------------------------------------------------------

export interface SheetPreview {
  spreadsheetTitle: string;
  tab: string;
  columns: DetectedColumn[];
  rowCount: number;
  sample: string[][];
}

export const MAX_SHEET_ROWS = 5000;

export async function previewSheet(ctx: WsContext, spreadsheetId: string, tab: string): Promise<SheetPreview & { header: string[]; rows: string[][] }> {
  const tok = await token(ctx, 'sheets');
  const info = await google(() => getSpreadsheet(tok, spreadsheetId));
  if (!info.tabs.some((t) => t.title === tab)) throw new HttpError(404, `The spreadsheet has no tab called “${tab}”.`, 'not_found');
  const values = await google(() => getTabValues(tok, spreadsheetId, tab, MAX_SHEET_ROWS + 1));
  const [header = [], ...rows] = values;
  const filled = rows.filter((r) => r.some((v) => v.trim()));
  if (filled.length > MAX_SHEET_ROWS) throw new HttpError(413, `That tab has more than ${MAX_SHEET_ROWS} rows; split it first.`, 'too_large');
  return { spreadsheetTitle: info.title, tab, columns: detectColumns(header, filled), rowCount: filled.length, sample: filled.slice(0, 5), header, rows: filled };
}

export async function importSheet(
  ctx: WsContext,
  input: { spreadsheetId: string; tab: string; parent: ParentRef; title?: string; columns?: { index: number; type: DetectedColumn['type'] }[] }
): Promise<{ page: Page; database: Database; created: number }> {
  assertNotGuest(ctx);
  const preview = await previewSheet(ctx, input.spreadsheetId, input.tab);
  let cols = preview.columns;
  if (input.columns?.length) {
    // Type overrides from the preview step (re-detect options for select types).
    cols = cols.map((c) => {
      const o = input.columns!.find((x) => x.index === c.index);
      if (!o || o.type === c.type || c.type === 'title' || o.type === 'title') return c;
      if (o.type === 'select' || o.type === 'multi_select') {
        const vals = preview.rows.map((r) => String(r[c.index] ?? '').trim()).filter(Boolean);
        const options = [...new Set(o.type === 'multi_select' ? vals.flatMap((v) => v.split(/[,;]/).map((t) => t.trim()).filter(Boolean)) : vals)].slice(0, 100);
        return { ...c, type: o.type, options };
      }
      return { index: c.index, name: c.name, type: o.type, dateOrder: c.dateOrder, includeTime: c.includeTime };
    });
  }
  const title = (input.title || `${preview.spreadsheetTitle} – ${preview.tab}`).trim().slice(0, 200);
  const created = await createPage(ctx, { parent: input.parent, kind: 'database', title, icon: { type: 'emoji', value: '📊' } });
  if (!created.page || !created.database || !created.view) throw new HttpError(500, 'Could not create the database.', 'internal');
  const schema = buildSchema(cols);
  const now = nowIso();
  await ctx.db.collection(COLLECTIONS.databases).doc(created.database.id).update({
    properties: schema.properties,
    propertyOrder: schema.propertyOrder,
    titlePropertyId: schema.titlePropertyId,
    updatedAt: now,
    updatedBy: ctx.uid,
  });
  await ctx.db.collection(COLLECTIONS.views).doc(created.view.id).update({ visibleProperties: schema.propertyOrder, updatedAt: now, updatedBy: ctx.uid });

  const rows = sheetRowsToRows(cols, schema, preview.rows);
  let total = 0;
  // createRows writes rows + the database counter in one transaction (≤ 500 writes).
  for (let i = 0; i < rows.length; i += 400) {
    const res = await createRows(ctx, created.database.id, rows.slice(i, i + 400));
    total += res.created;
  }
  await touchIntegration(ctx.db, ctx.uid);
  const database = { ...created.database, properties: schema.properties, propertyOrder: schema.propertyOrder, titlePropertyId: schema.titlePropertyId };
  return { page: created.page, database, created: total };
}

// ---------------------------------------------------------------------------
// Drive: attach, export
// ---------------------------------------------------------------------------

export async function attachDriveFile(ctx: WsContext, input: { pageId: string; propertyId: string; fileId: string }): Promise<{ file: FileValue; files: FileValue[] }> {
  const page = await loadPage(ctx, input.pageId);
  assertCanEdit(ctx, page);
  if (!page.databaseId) throw new HttpError(400, 'Only database rows have file properties.', 'bad_request');
  const dbSnap = await ctx.db.collection(COLLECTIONS.databases).doc(page.databaseId).get();
  const prop = (dbSnap.data() as Database | undefined)?.properties[input.propertyId];
  if (!prop || prop.type !== 'files') throw new HttpError(400, 'That property isn’t a Files property.', 'bad_request');
  const tok = await token(ctx, 'drive');
  const meta: DriveFileMeta = await google(() => getFileMetadata(tok, input.fileId));
  if (!meta.webViewLink || !/^https:\/\//.test(meta.webViewLink)) throw new HttpError(400, 'That Drive file has no shareable link.', 'bad_request');
  const file: FileValue = { name: meta.name.slice(0, 300), url: meta.webViewLink, contentType: meta.mimeType, ...(meta.size ? { size: Number(meta.size) } : {}) };
  const ref = ctx.db.collection(COLLECTIONS.pages).doc(page.id);
  const files = await ctx.db.runTransaction(async (tx) => {
    const fresh = (await tx.get(ref)).data() as Page;
    const current = Array.isArray(fresh.properties?.[input.propertyId]) ? (fresh.properties[input.propertyId] as FileValue[]) : [];
    if (current.length >= 50) throw new HttpError(400, 'A Files property holds at most 50 files.', 'bad_request');
    const next = current.some((f) => f.url === file.url) ? current : [...current, file];
    const now = nowIso();
    tx.update(ref, new FieldPath('properties', input.propertyId), next, 'updatedAt', now, 'updatedBy', ctx.uid, 'lastEditedAt', now, 'lastEditedBy', ctx.uid);
    return next;
  });
  return { file, files };
}

export async function exportPageToDrive(ctx: WsContext, input: { pageId: string; format: 'gdoc' | 'pdf' }): Promise<{ fileId: string; name: string; webViewLink: string | null }> {
  const page = await loadPage(ctx, input.pageId);
  assertCanView(ctx, page);
  assertNotGuest(ctx);
  const tok = await token(ctx, 'drive');
  const rendered = await renderPage(ctx.db, wsBucket(ctx), page, appBaseUrl());
  const doc = await google(() => uploadHtmlAsGoogleDoc(tok, rendered.title, rendered.documentHtml));
  let result: DriveFileMeta = doc;
  if (input.format === 'pdf') {
    // Drive renders the PDF from the converted Doc; the temporary Doc is removed afterwards.
    try {
      const pdf = await google(() => exportFile(tok, doc.id, 'application/pdf'));
      result = await google(() => uploadFile(tok, { name: `${rendered.title}.pdf`, media: pdf.bytes, mediaType: 'application/pdf' }));
    } finally {
      await deleteFile(tok, doc.id).catch(() => undefined);
    }
  }
  await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'page.exported', targetId: page.id, targetTitle: page.title, details: { format: input.format === 'pdf' ? 'drive_pdf' : 'google_doc' } }).catch(() => undefined);
  await touchIntegration(ctx.db, ctx.uid);
  return { fileId: result.id, name: result.name, webViewLink: result.webViewLink || null };
}

// ---------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------

export async function sendPageAsEmail(
  ctx: WsContext,
  input: { pageId: string; to: string[]; cc?: string[]; subject?: string; message?: string }
): Promise<{ id: string }> {
  const page = await loadPage(ctx, input.pageId);
  assertCanView(ctx, page);
  assertNotGuest(ctx);
  const tok = await token(ctx, 'gmail');
  const rendered = await renderPage(ctx.db, wsBucket(ctx), page, appBaseUrl());
  const note = (input.message || '').trim().slice(0, 5000);
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const html = `${note ? `<p>${esc(note).replace(/\n/g, '<br>')}</p><hr>` : ''}${rendered.bodyHtml}<p style="color:#6b7283;font-size:12px"><a href="${esc(rendered.url)}">Open in the workspace</a> (requires access)</p>`;
  const text = `${note ? `${note}\n\n---\n\n` : ''}${rendered.text}\n\nOpen in the workspace: ${rendered.url}`;
  let mime: string;
  try {
    mime = buildMimeMessage({ to: input.to, cc: input.cc, subject: input.subject || rendered.title, text, html });
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : 'Invalid email.', 'bad_request');
  }
  const sent = await google(() => sendGmail(tok, mime));
  await recordAudit(ctx.db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.uid,
    action: 'page.exported',
    targetId: page.id,
    targetTitle: page.title,
    details: { format: 'gmail', recipients: input.to.length + (input.cc?.length || 0) },
  }).catch(() => undefined);
  await touchIntegration(ctx.db, ctx.uid);
  return { id: sent.id };
}

// ---------------------------------------------------------------------------
// Calendar → meeting notes
// ---------------------------------------------------------------------------

export async function createMeetingNotes(ctx: WsContext, input: { calendarId: string; eventId: string; parent: ParentRef }): Promise<{ page: Page }> {
  assertNotGuest(ctx);
  const tok = await token(ctx, 'calendar');
  const ev = await google(() => getEvent(tok, input.calendarId, input.eventId));
  const when = ev.start?.dateTime || ev.start?.date || '';
  const title = `${ev.summary || 'Meeting'}${when ? ` – ${when.slice(0, 10)}` : ''}`;
  const { page } = await createPage(ctx, { parent: input.parent, kind: 'page', title, icon: { type: 'emoji', value: '🗓️' } });
  if (!page) throw new HttpError(500, 'Could not create the page.', 'internal');
  const attendees = (ev.attendees || []).filter((a) => a.email);
  const blocks: ImportedBlock[] = [
    {
      type: 'paragraph',
      content: [
        { text: 'When: ', styles: { bold: true } },
        { text: when ? new Date(when).toUTCString().replace(' GMT', ' UTC') : 'Not set' },
        ...(ev.htmlLink ? [{ text: '  ·  ' }, { text: 'Open in Google Calendar', href: ev.htmlLink }] : []),
        ...(meetLink(ev) ? [{ text: '  ·  ' }, { text: 'Join Google Meet', href: meetLink(ev)! }] : []),
      ],
    },
    { type: 'heading', props: { level: 2 }, content: [{ text: 'Attendees' }] },
    ...(attendees.length
      ? attendees.map((a) => ({ type: 'bulletListItem', content: [{ text: a.displayName ? `${a.displayName} <${a.email}>` : a.email! }] }))
      : [{ type: 'paragraph', content: [{ text: 'No other attendees.' }] }]),
    { type: 'heading', props: { level: 2 }, content: [{ text: 'Agenda' }] },
    ...((ev.description || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 100)
      .map((l) => ({ type: 'paragraph', content: [{ text: l.slice(0, 2000) }] })) as ImportedBlock[]),
    { type: 'heading', props: { level: 2 }, content: [{ text: 'Notes' }] },
    { type: 'paragraph' },
    { type: 'heading', props: { level: 2 }, content: [{ text: 'Action items' }] },
    { type: 'checkListItem', props: { checked: false } },
  ];
  await writeContent(ctx, page, blocks);
  return { page };
}

/** Can this member edit the database that hosts `containerPageId`? (For export config UI.) */
export function canEditPage(ctx: WsContext, page: Page): boolean {
  return canEdit(page, ctx.principals);
}
