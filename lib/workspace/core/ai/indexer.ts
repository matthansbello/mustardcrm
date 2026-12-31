/**
 * Search index for Ask the workspace (notionprd.md §9.2.2 "Indexing"). Framework-free: the
 * Cloud Functions trigger/worker (functions-workspace/src/aiIndex.ts) and the admin "Rebuild
 * search index" route share it.
 *
 *   page write ──▶ enqueuePageIndex()  ws_ai_index/{pageId}.dueAt = now + 2 min (debounced,
 *                                       at most 10 min after the first queued edit)
 *   every 2 min ─▶ processIndexQueue() for each due page: indexPage()
 *
 * indexPage() renders title + row properties + body text, hashes it, and only calls the
 * embedding model when the text changed (cost). Chunks are stored in ws_embeddings with a
 * copy of the page's ACL tokens, teamspace and ancestors — a convenience for pre-filtering
 * only: retrieval ALWAYS re-reads the live page and re-checks access (retrieval.ts).
 * Pages that are trashed, AI-excluded (on themselves or an ancestor), in a teamspace with AI
 * off, or templates have their chunks deleted and are not embedded.
 */
import * as Y from 'yjs';
import { FieldValue, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../shared/config';
import { getRowValue, valueToText } from '../../shared/query';
import type { Database, Page, RowRecord, Workspace, WorkspaceMember } from '../../shared/types';
import { readSnapshot, type WsBucket } from '../snapshot';
import { relatedRowShareable } from '../formulas';
import { createAiAccessChecker } from './access';
import { chunkLines, embeddingInput, MAX_CHUNKS_PER_PAGE, textHash, ydocLines, type TextLine } from './chunk';
import type { AiProvider } from './provider';
import { aiLimitsOf, limitReached, readUsage, recordAiUsage, usageMonth } from './usage';

export const INDEX_DEBOUNCE_MS = 2 * 60_000;
export const INDEX_MAX_DELAY_MS = 10 * 60_000;
const EMBED_BATCH = 50;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** ws_ai_index/{pageId} */
export interface PageIndexState {
  workspaceId: string;
  pageId: string;
  /** When the page should be (re)indexed; null when nothing is pending. */
  dueAt: string | null;
  firstQueuedAt: string | null;
  textHash: string | null;
  chunkCount: number;
  status: 'pending' | 'indexed' | 'skipped' | 'error';
  reason?: string | null;
  /** Copies written onto the chunks, to detect ACL / move changes without re-embedding. */
  aclKey?: string | null;
  indexedAt?: string | null;
  attempts?: number;
}

/** ws_embeddings/{pageId}_{chunkIndex} */
export interface EmbeddingChunkDoc {
  workspaceId: string;
  pageId: string;
  chunkIndex: number;
  title: string;
  heading: string | null;
  text: string;
  embedding: unknown; // VectorValue (FieldValue.vector on write)
  aclReaders: string[];
  teamspaceId: string | null;
  ancestorIds: string[];
  databaseId: string | null;
  textHash: string;
  updatedAt: string;
}

export interface IndexDeps {
  db: Firestore;
  bucket: WsBucket;
  provider: AiProvider;
  now?: () => Date;
}

export type IndexOutcome =
  | { status: 'indexed'; chunks: number }
  | { status: 'unchanged'; metadataUpdated: boolean }
  | { status: 'removed'; reason: string }
  | { status: 'skipped'; reason: string };

export const chunkDocId = (pageId: string, index: number) => `${pageId}_${index}`;

/** Fields whose change can change the index (content saves bump lastEditedAt). */
const RELEVANT: (keyof Page)[] = ['title', 'properties', 'lastEditedAt', 'plainTextPreview', 'aiExcluded', 'deletedAt', 'aclReaders', 'teamspaceId', 'ancestorIds', 'isTemplate', 'workspaceTemplateId'];

export function indexRelevantChange(before: Partial<Page> | null, after: Partial<Page> | null): boolean {
  if (!before || !after) return true;
  return RELEVANT.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

/** Pure: the next dueAt for a page, or null when the existing schedule is close enough. */
export function nextDueAt(state: Pick<PageIndexState, 'dueAt' | 'firstQueuedAt'> | null, now: Date): { dueAt: string; firstQueuedAt: string } | null {
  const first = state?.dueAt && state.firstQueuedAt ? new Date(state.firstQueuedAt) : now;
  const due = new Date(Math.min(now.getTime() + INDEX_DEBOUNCE_MS, first.getTime() + INDEX_MAX_DELAY_MS));
  if (state?.dueAt && Math.abs(new Date(state.dueAt).getTime() - due.getTime()) < 30_000) return null;
  return { dueAt: due.toISOString(), firstQueuedAt: first.toISOString() };
}

/** Debounced: schedule (or push back) indexing of one page. At most one write per 30 s per page. */
export async function enqueuePageIndex(db: Firestore, page: Pick<Page, 'id' | 'workspaceId'>, now = new Date()): Promise<boolean> {
  if (!SAFE_ID.test(page.id)) return false;
  const ref = db.collection(COLLECTIONS.aiIndex).doc(page.id);
  const snap = await ref.get();
  const state = snap.exists ? (snap.data() as PageIndexState) : null;
  const next = nextDueAt(state, now);
  if (!next) return false;
  await ref.set({ workspaceId: page.workspaceId, pageId: page.id, ...next, status: 'pending', attempts: 0 }, { merge: true });
  return true;
}

/** Queue every page below `pageId` (AI exclusion is inherited) or in a teamspace. */
export async function enqueueMany(db: Firestore, pages: { id: string; workspaceId: string }[], now = new Date()): Promise<number> {
  let n = 0;
  for (let i = 0; i < pages.length; i += 400) {
    const batch = db.batch();
    for (const p of pages.slice(i, i + 400)) {
      if (!SAFE_ID.test(p.id)) continue;
      batch.set(
        db.collection(COLLECTIONS.aiIndex).doc(p.id),
        { workspaceId: p.workspaceId, pageId: p.id, dueAt: new Date(now.getTime() + INDEX_DEBOUNCE_MS).toISOString(), firstQueuedAt: now.toISOString(), status: 'pending', attempts: 0 },
        { merge: true }
      );
      n++;
    }
    await batch.commit();
  }
  return n;
}

async function deleteRefs(db: Firestore, refs: DocumentReference[]) {
  for (let i = 0; i < refs.length; i += 450) {
    const batch = db.batch();
    refs.slice(i, i + 450).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}

/** Remove every chunk of a page (and, with `dropState`, its index state). */
export async function deletePageChunks(db: Firestore, pageId: string, opts: { fromIndex?: number; dropState?: boolean } = {}): Promise<number> {
  const snap = await db.collection(COLLECTIONS.embeddings).where('pageId', '==', pageId).select('chunkIndex').get();
  const refs = snap.docs.filter((d) => Number(d.get('chunkIndex')) >= (opts.fromIndex ?? 0)).map((d) => d.ref);
  if (opts.dropState) refs.push(db.collection(COLLECTIONS.aiIndex).doc(pageId));
  await deleteRefs(db, refs);
  return refs.length;
}

// ---------------------------------------------------------------------------
// Page → text
// ---------------------------------------------------------------------------

async function propertyLines(db: Firestore, page: Page): Promise<TextLine[]> {
  if (!page.databaseId || !SAFE_ID.test(page.databaseId)) return [];
  const snap = await db.collection(COLLECTIONS.databases).doc(page.databaseId).get();
  if (!snap.exists) return [];
  const database = snap.data() as Database;
  const uids = new Set<string>();
  const relationIds = new Set<string>();
  for (const prop of Object.values(database.properties || {})) {
    const v = page.properties?.[prop.id];
    if (prop.type === 'person' && Array.isArray(v)) v.forEach((u) => typeof u === 'string' && SAFE_ID.test(u) && uids.add(u));
    if (prop.type === 'relation' && Array.isArray(v)) v.slice(0, 30).forEach((id) => typeof id === 'string' && SAFE_ID.test(id) && relationIds.add(id));
  }
  const names = new Map<string, string>();
  if (uids.size) {
    const snaps = await db.getAll(...[...uids].slice(0, 50).map((u) => db.collection(COLLECTIONS.members).doc(`${page.workspaceId}_${u}`)));
    snaps.forEach((s) => s.exists && names.set(String(s.get('uid')), (s.data() as WorkspaceMember).displayName || 'Member'));
  }
  // Related rows' titles only (never their content), and only when everyone who can read this
  // row can read the related row too: retrieval re-checks the *source* page, not related ones.
  const titles = new Map<string, string>();
  if (relationIds.size) {
    const snaps = await db.getAll(...[...relationIds].map((id) => db.collection(COLLECTIONS.pages).doc(id)));
    snaps.forEach((s) => {
      const related = s.exists ? (s.data() as Page) : null;
      if (related && !related.deletedAt && relatedRowShareable(page, related)) titles.set(s.id, String(related.title || 'Untitled'));
    });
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
  const out: TextLine[] = [];
  for (const id of database.propertyOrder || []) {
    const prop = database.properties[id];
    if (!prop || ['title', 'button', 'created_by', 'last_edited_by', 'created_time', 'last_edited_time'].includes(prop.type)) continue;
    const value = valueToText(getRowValue(row, prop), prop, { userName: (u) => names.get(u) || 'Former member', pageTitle: (pid) => titles.get(pid) });
    if (value) out.push({ text: `${prop.name}: ${value}` });
  }
  return out;
}

/** Title, row properties and body lines of a page, as indexed. */
export async function pageIndexLines(db: Firestore, bucket: WsBucket, page: Page): Promise<TextLine[]> {
  const [props, snapshot] = await Promise.all([propertyLines(db, page), readSnapshot(bucket, page.id)]);
  const doc = new Y.Doc();
  if (snapshot.state.byteLength) Y.applyUpdate(doc, snapshot.state);
  const body = ydocLines(doc);
  const lines = [...props, ...body];
  if (!lines.length && page.title?.trim()) lines.push({ text: page.title.trim() });
  return lines;
}

const aclKeyOf = (page: Page) => JSON.stringify([page.aclReaders || [], page.teamspaceId ?? null, page.ancestorIds || [], page.title || '']);

// ---------------------------------------------------------------------------
// Index one page
// ---------------------------------------------------------------------------

export async function indexPage(deps: IndexDeps, pageId: string, opts: { force?: boolean } = {}): Promise<IndexOutcome> {
  const { db, provider } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const stateRef = db.collection(COLLECTIONS.aiIndex).doc(pageId);
  const pageSnap = await db.collection(COLLECTIONS.pages).doc(pageId).get();
  if (!pageSnap.exists) {
    await deletePageChunks(db, pageId, { dropState: true });
    return { status: 'removed', reason: 'missing' };
  }
  const page = { ...(pageSnap.data() as Page), id: pageId };
  const base = { workspaceId: page.workspaceId, pageId, dueAt: null, firstQueuedAt: null, indexedAt: now.toISOString() };

  const wsSnap = await db.collection(COLLECTIONS.workspaces).doc(page.workspaceId).get();
  const workspace = wsSnap.data() as Workspace | undefined;
  if (!workspace || workspace.settings?.aiEnabled === false) {
    await stateRef.set({ ...base, status: 'skipped', reason: 'ai_off' }, { merge: true });
    return { status: 'skipped', reason: 'ai_off' };
  }

  // System check (no principals): trashed / AI-excluded (inherited) / teamspace AI off.
  // Row templates and saved workspace templates are scaffolding, not knowledge.
  const blocked = page.isTemplate || page.workspaceTemplateId ? 'template' : await createAiAccessChecker(db, null).check(page);
  if (blocked) {
    await deletePageChunks(db, pageId);
    await stateRef.set({ ...base, status: 'skipped', reason: blocked, textHash: null, chunkCount: 0, aclKey: null }, { merge: true });
    return { status: 'removed', reason: blocked };
  }

  const stateSnap = await stateRef.get();
  const state = stateSnap.exists ? (stateSnap.data() as PageIndexState) : null;
  const lines = await pageIndexLines(db, deps.bucket, page);
  const hash = textHash(`${page.title || ''}\n${lines.map((l) => `${l.heading ? '#' : ''}${l.text}`).join('\n')}`);
  const aclKey = aclKeyOf(page);

  if (!opts.force && state?.textHash === hash && state.status === 'indexed') {
    let metadataUpdated = false;
    if (state.aclKey !== aclKey) {
      const chunks = await db.collection(COLLECTIONS.embeddings).where('pageId', '==', pageId).select().get();
      const batch = db.batch();
      chunks.docs.forEach((d) =>
        batch.update(d.ref, { aclReaders: page.aclReaders || [], teamspaceId: page.teamspaceId ?? null, ancestorIds: page.ancestorIds || [], title: page.title || 'Untitled', updatedAt: now.toISOString() })
      );
      if (chunks.size) await batch.commit();
      metadataUpdated = true;
    }
    await stateRef.set({ ...base, status: 'indexed', reason: null, aclKey }, { merge: true });
    return { status: 'unchanged', metadataUpdated };
  }

  // Workspace budget: indexing counts against the workspace (uid null) and stops at its limit.
  const timeZone = workspace.settings?.timezone || DEFAULT_TIMEZONE;
  const usage = await readUsage(db, page.workspaceId, null, usageMonth(now, timeZone));
  if (limitReached(usage, aiLimitsOf(workspace), false)) {
    await stateRef.set({ ...base, status: 'skipped', reason: 'limit' }, { merge: true });
    return { status: 'skipped', reason: 'limit' };
  }

  const chunks = chunkLines(lines).slice(0, MAX_CHUNKS_PER_PAGE);
  const title = page.title || 'Untitled';
  const vectors: number[][] = [];
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    const part = chunks.slice(i, i + EMBED_BATCH);
    const res = await provider.embed(part.map((c) => embeddingInput(title, c)), 'document');
    vectors.push(...res.vectors);
    await recordAiUsage(db, { workspaceId: page.workspaceId, uid: null, feature: 'embed', usage: res.usage, timeZone, at: now });
  }

  const at = now.toISOString();
  for (let i = 0; i < chunks.length; i += 400) {
    const batch = db.batch();
    for (const c of chunks.slice(i, i + 400)) {
      const doc: EmbeddingChunkDoc = {
        workspaceId: page.workspaceId,
        pageId,
        chunkIndex: c.index,
        title,
        heading: c.heading,
        text: c.text,
        embedding: FieldValue.vector(vectors[c.index]),
        aclReaders: page.aclReaders || [],
        teamspaceId: page.teamspaceId ?? null,
        ancestorIds: page.ancestorIds || [],
        databaseId: page.databaseId ?? null,
        textHash: hash,
        updatedAt: at,
      };
      batch.set(db.collection(COLLECTIONS.embeddings).doc(chunkDocId(pageId, c.index)), doc);
    }
    await batch.commit();
  }
  await deletePageChunks(db, pageId, { fromIndex: chunks.length });
  await stateRef.set({ ...base, status: 'indexed', reason: null, textHash: hash, chunkCount: chunks.length, aclKey, attempts: 0 }, { merge: true });
  return { status: 'indexed', chunks: chunks.length };
}

/** Index every page whose debounce has elapsed. Returns counts per outcome. */
export async function processIndexQueue(deps: IndexDeps, opts: { limit?: number; budgetMs?: number } = {}): Promise<Record<string, number>> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const started = Date.now();
  const snap = await db
    .collection(COLLECTIONS.aiIndex)
    .where('dueAt', '<=', now.toISOString())
    .orderBy('dueAt')
    .limit(opts.limit ?? 60)
    .get();
  const counts: Record<string, number> = {};
  for (const d of snap.docs) {
    if (opts.budgetMs && Date.now() - started > opts.budgetMs) break;
    const state = d.data() as PageIndexState;
    // Claim it: a later edit sets dueAt again and the page is picked up on a later run.
    await d.ref.update({ dueAt: null, firstQueuedAt: null });
    try {
      const out = await indexPage(deps, d.id);
      counts[out.status] = (counts[out.status] ?? 0) + 1;
    } catch (err) {
      const attempts = (state.attempts ?? 0) + 1;
      counts.error = (counts.error ?? 0) + 1;
      await d.ref.set(
        {
          status: 'error',
          reason: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          attempts,
          // Retry with backoff, three times.
          dueAt: attempts < 3 ? new Date(Date.now() + attempts * 10 * 60_000).toISOString() : null,
        },
        { merge: true }
      );
    }
  }
  return counts;
}
