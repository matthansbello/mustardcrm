/**
 * Render a page (its properties when it's a database row, then its content) as HTML and
 * plain text, for "Export to Google Doc / PDF" and "Send as email". Framework-free.
 */
import * as Y from 'yjs';
import type { Firestore } from 'firebase-admin/firestore';
import { readSnapshot, type WsBucket } from '../../core/snapshot';
import { deriveContent } from '../../core/derive';
import { COLLECTIONS } from '../../shared/config';
import { getRowValue, valueToText } from '../../shared/query';
import type { Database, Page, RowRecord, WorkspaceMember } from '../../shared/types';
import { escapeHtml, ydocToHtml } from './blocks';
import { rowUrl } from './calendarSync';

export interface RenderedPage {
  title: string;
  /** Body fragment (no <html>). */
  bodyHtml: string;
  /** Standalone HTML document (for Drive conversion). */
  documentHtml: string;
  text: string;
  url: string;
}

async function propertyLines(db: Firestore, page: Page): Promise<{ name: string; value: string }[]> {
  if (!page.databaseId) return [];
  const snap = await db.collection(COLLECTIONS.databases).doc(page.databaseId).get();
  if (!snap.exists) return [];
  const database = snap.data() as Database;
  const uids = new Set<string>([page.createdBy, page.lastEditedBy]);
  const relationIds = new Set<string>();
  for (const prop of Object.values(database.properties)) {
    const v = page.properties?.[prop.id];
    if (prop.type === 'person' && Array.isArray(v)) v.forEach((u) => typeof u === 'string' && uids.add(u));
    if (prop.type === 'relation' && Array.isArray(v)) v.slice(0, 50).forEach((id) => typeof id === 'string' && relationIds.add(id));
  }
  const names = new Map<string, string>();
  const members = [...uids].filter(Boolean).slice(0, 100);
  if (members.length) {
    const snaps = await db.getAll(...members.map((u) => db.collection(COLLECTIONS.members).doc(`${page.workspaceId}_${u}`)));
    snaps.forEach((s) => s.exists && names.set(String(s.get('uid')), (s.data() as WorkspaceMember).displayName || (s.data() as WorkspaceMember).email));
  }
  const titles = new Map<string, string>();
  if (relationIds.size) {
    const snaps = await db.getAll(...[...relationIds].map((id) => db.collection(COLLECTIONS.pages).doc(id)));
    // Only titles of rows in the same workspace; access was checked on the page being sent.
    snaps.forEach((s) => s.exists && s.get('workspaceId') === page.workspaceId && titles.set(s.id, String(s.get('title') || 'Untitled')));
  }
  const row: RowRecord = {
    id: page.id,
    title: page.title,
    properties: page.properties || {},
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    lastEditedAt: page.lastEditedAt,
    lastEditedBy: page.lastEditedBy,
    rowNumber: page.rowNumber,
    sortKey: page.sortKey,
  };
  const out: { name: string; value: string }[] = [];
  for (const id of database.propertyOrder) {
    const prop = database.properties[id];
    if (!prop || prop.type === 'title' || prop.type === 'button' || prop.type === 'formula' || prop.type === 'rollup') continue;
    const value = valueToText(getRowValue(row, prop), prop, { userName: (u) => names.get(u) || 'Former member', pageTitle: (pid) => titles.get(pid) });
    if (value) out.push({ name: prop.name, value });
  }
  return out;
}

export async function renderPage(db: Firestore, bucket: WsBucket, page: Page, appUrl: string): Promise<RenderedPage> {
  const { state } = await readSnapshot(bucket, page.id);
  const doc = new Y.Doc();
  if (state.byteLength) Y.applyUpdate(doc, state);
  const pageUrl = (id: string) => rowUrl(appUrl, page.workspaceId, id);
  const content = ydocToHtml(doc, { pageUrl });
  const props = await propertyLines(db, page);
  const title = page.title || 'Untitled';
  const propsHtml = props.length
    ? `<table style="border-collapse:collapse;margin-bottom:16px">${props
        .map((p) => `<tr><td style="padding:2px 12px 2px 0;color:#6b7283">${escapeHtml(p.name)}</td><td style="padding:2px 0">${escapeHtml(p.value)}</td></tr>`)
        .join('')}</table>`
    : '';
  const bodyHtml = `<h1>${escapeHtml(title)}</h1>${propsHtml}${content}`;
  const text = [title, '', ...props.map((p) => `${p.name}: ${p.value}`), ...(props.length ? [''] : []), deriveContent(doc).plainText].join('\n');
  return {
    title,
    bodyHtml,
    documentHtml: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${bodyHtml}</body></html>`,
    text,
    url: pageUrl(page.id),
  };
}
