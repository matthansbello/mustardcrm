import 'server-only';
import * as Y from 'yjs';
import { PREVIEW_CHARS, YDOC_FRAGMENT, ydocSnapshotPath } from '@/lib/workspace/shared/config';
import { HttpError, type WsContext } from './context';

/**
 * Page content persistence (Phase 1, ADR-005).
 *
 * The browser edits a Yjs document and sends *updates*; the server merges each update into
 * the latest snapshot in Cloud Storage (ydocs/{pageId}/snapshot.bin) under a generation
 * precondition, so concurrent saves from different tabs/users merge instead of
 * overwriting each other (Yjs updates are commutative and idempotent). The merged state
 * is returned so the client picks up everyone else's edits.
 *
 * The Hocuspocus collab server (Phase 2) replaces the transport but keeps this exact
 * storage layout and derived-data extraction.
 */

const MAX_RETRIES = 6;

function bucket(ctx: WsContext) {
  return ctx.admin.adminStorage.bucket();
}

/** Latest merged state + its Storage generation (0 when the page has no content yet). */
export async function loadSnapshot(ctx: WsContext, pageId: string): Promise<{ state: Uint8Array; generation: string }> {
  const file = bucket(ctx).file(ydocSnapshotPath(pageId));
  try {
    const [meta] = await file.getMetadata();
    const generation = String(meta.generation ?? '0');
    const [buf] = await bucket(ctx).file(ydocSnapshotPath(pageId), { generation }).download();
    return { state: new Uint8Array(buf), generation };
  } catch (err) {
    if (isNotFound(err)) return { state: new Uint8Array(), generation: '0' };
    throw err;
  }
}

function isNotFound(err: unknown) {
  const code = (err as { code?: unknown })?.code;
  return code === 404 || code === '404' || /No such object|Not Found/i.test(String((err as Error)?.message));
}

function isPreconditionFailed(err: unknown) {
  const code = (err as { code?: unknown })?.code;
  return code === 412 || code === '412' || /precondition/i.test(String((err as Error)?.message));
}

/** Merge `update` into the stored snapshot. Returns the merged state. */
export async function mergeUpdate(
  ctx: WsContext,
  pageId: string,
  update: Uint8Array
): Promise<{ doc: Y.Doc; state: Uint8Array; changed: boolean }> {
  if (update.byteLength > 8 * 1024 * 1024) throw new HttpError(413, 'This change is too large to save.', 'too_large');

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const { state, generation } = await loadSnapshot(ctx, pageId);
    const doc = new Y.Doc({ gc: true });
    try {
      if (state.byteLength) Y.applyUpdate(doc, state);
      if (update.byteLength) Y.applyUpdate(doc, update);
    } catch {
      throw new HttpError(400, 'The content update could not be read.', 'bad_update');
    }
    const merged = Y.encodeStateAsUpdate(doc);
    // Nothing new: skip the write (common for keep-alive saves).
    if (state.byteLength && equalBytes(merged, state)) return { doc, state: merged, changed: false };
    if (!state.byteLength && !update.byteLength) return { doc, state: merged, changed: false };

    try {
      await bucket(ctx)
        .file(ydocSnapshotPath(pageId))
        .save(Buffer.from(merged), {
          resumable: false,
          contentType: 'application/octet-stream',
          // 0 = "only if the object doesn't exist yet".
          preconditionOpts: { ifGenerationMatch: generation },
          metadata: { cacheControl: 'private, max-age=0, no-store' },
        });
      return { doc, state: merged, changed: true };
    } catch (err) {
      if (isPreconditionFailed(err)) {
        // Someone else saved in between: reload and merge again.
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1) + Math.random() * 60));
        continue;
      }
      throw err;
    }
  }
  throw new HttpError(409, 'The page is being saved by others right now. Retrying…', 'conflict');
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Derived data
// ---------------------------------------------------------------------------

export interface DerivedContent {
  plainText: string;
  plainTextPreview: string;
  linkedPageIds: string[];
  mentionedUserIds: string[];
  inlineDatabaseIds: string[];
}

const PAGE_HREF = /\/w\/[A-Za-z0-9_-]+\/p\/([A-Za-z0-9_-]+)/g;
const BLOCK_ELEMENTS = new Set(['blockContainer', 'blockGroup']);

/**
 * Walk the BlockNote/y-prosemirror tree: `blockGroup > blockContainer > <block> > text`.
 * Custom blocks/inline content store references as attributes (see lib/workspace/editor).
 */
export function deriveContent(doc: Y.Doc): DerivedContent {
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  const lines: string[] = [];
  const linked = new Set<string>();
  const mentioned = new Set<string>();
  const databases = new Set<string>();
  let line = '';

  const flush = () => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
    line = '';
  };

  const visit = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment | Y.XmlHook) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert === 'string') line += op.insert;
        const link = op.attributes?.link as { href?: string } | undefined;
        if (link?.href) for (const m of link.href.matchAll(PAGE_HREF)) linked.add(m[1]);
      }
      return;
    }
    if (node instanceof Y.XmlElement) {
      const attrs = node.getAttributes() as Record<string, unknown>;
      const name = node.nodeName;
      if (name === 'mention') {
        const kind = String(attrs.kind ?? '');
        const id = String(attrs.id ?? '');
        if (kind === 'page' && id) linked.add(id);
        if (kind === 'user' && id) mentioned.add(id);
        if (attrs.label) line += `@${String(attrs.label)}`;
      }
      if (name === 'pageLink' && attrs.pageId) linked.add(String(attrs.pageId));
      if (name === 'database' && attrs.databaseId) databases.add(String(attrs.databaseId));
      const isBlock = BLOCK_ELEMENTS.has(name);
      if (isBlock) flush();
      node.toArray().forEach((child) => visit(child as Y.XmlElement | Y.XmlText));
      if (isBlock) flush();
      return;
    }
    if (node instanceof Y.XmlFragment) node.toArray().forEach((child) => visit(child as Y.XmlElement | Y.XmlText));
  };
  visit(fragment);
  flush();

  const plainText = lines.join('\n');
  return {
    plainText,
    plainTextPreview: plainText.slice(0, PREVIEW_CHARS),
    linkedPageIds: [...linked].slice(0, 500),
    mentionedUserIds: [...mentioned].slice(0, 200),
    inlineDatabaseIds: [...databases],
  };
}

/** Rewrite id attributes (e.g. inline database ids) in a snapshot, for duplicates. */
export function remapSnapshot(state: Uint8Array, idMap: Map<string, string>): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const visit = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    if (node instanceof Y.XmlElement) {
      const attrs = node.getAttributes() as Record<string, unknown>;
      for (const [key, value] of Object.entries(attrs)) {
        if (typeof value === 'string' && idMap.has(value)) node.setAttribute(key, idMap.get(value)!);
      }
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      node.toArray().forEach((c) => visit(c as Y.XmlElement | Y.XmlText));
    }
  };
  doc.transact(() => visit(doc.getXmlFragment(YDOC_FRAGMENT)));
  return Y.encodeStateAsUpdate(doc);
}
