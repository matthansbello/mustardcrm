/**
 * Phase 4 Cloud Functions: formula values in `page.computed` (notionprd.md §9.1). Re-exported
 * from ./index.ts.
 *
 * - `recomputeRowFormulas` (called by wsOnRowWritten): evaluates a row's formulas, with the
 *   rollups they read, and writes `computed.formulas` / `computed.formulaErrors` /
 *   `computed.timeDependent` only when they changed.
 * - wsFormulasOnDatabaseUpdated: when a database's formula definitions (or anything they
 *   read: property names, types, options, rollup settings) change, re-evaluates every row
 *   in pages of 300.
 * - wsFormulasNightly: every night (Africa/Lagos) re-evaluates rows flagged
 *   `computed.timeDependent` (formulas using now()/today()).
 *
 * Loop safety: these writes touch only `computed.*` and set no `updatedBy`/`updatedAt`, so
 * wsOnRowWritten sees no formula input change (formulaInputsChanged) and stops, and the
 * automation triggers see no title/property change and fire nothing.
 */
import { FieldPath, getFirestore, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { computePageFormulas, type FormulaDataSource } from '../../lib/workspace/core/formulas';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import { formulaCacheUpdate, formulaSchemaSignature, hasFormulas } from '../../lib/workspace/shared/formula/apply';
import type { Database, Page, Workspace } from '../../lib/workspace/shared/types';

const REGION = 'us-central1';
const db = (): Firestore => getFirestore();
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PAGE_SIZE = 300;
/** Most rows one schema change re-evaluates (bigger databases finish on their next edits). */
const MAX_ROWS_PER_SCHEMA_CHANGE = 20_000;

const tzCache = new Map<string, { tz: string; at: number }>();
export async function workspaceTimezoneFor(firestore: Firestore, workspaceId: string): Promise<string> {
  const hit = tzCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.tz;
  const snap = await firestore.collection(COLLECTIONS.workspaces).doc(workspaceId).get();
  const tz = (snap.data() as Workspace | undefined)?.settings?.timezone || DEFAULT_TIMEZONE;
  tzCache.set(workspaceId, { tz, at: Date.now() });
  return tz;
}

/** Admin SDK data source for the shared evaluation code (databases cached per invocation). */
export function firestoreFormulaSource(firestore: Firestore, cache = new Map<string, Database | null>()): FormulaDataSource {
  return {
    async getDatabase(id) {
      if (!cache.has(id)) {
        const snap = SAFE_ID.test(id) ? await firestore.collection(COLLECTIONS.databases).doc(id).get() : null;
        cache.set(id, snap?.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null);
      }
      return cache.get(id) ?? null;
    },
    async getPages(ids) {
      const safe = [...new Set(ids)].filter((id) => SAFE_ID.test(id));
      const out: Page[] = [];
      for (let i = 0; i < safe.length; i += 100) {
        const snaps = await firestore.getAll(...safe.slice(i, i + 100).map((id) => firestore.collection(COLLECTIONS.pages).doc(id)));
        for (const s of snaps) if (s.exists) out.push({ ...(s.data() as Page), id: s.id });
      }
      return out;
    },
  };
}

/** Field updates that bring a row's formula cache up to date ({} when nothing changed). */
export async function formulaUpdateFor(firestore: Firestore, database: Database, page: Page, opts: { timezone?: string; now?: Date; source?: FormulaDataSource } = {}): Promise<Record<string, unknown>> {
  if (page.isTemplate || page.deletedAt) return {};
  const timezone = opts.timezone ?? (await workspaceTimezoneFor(firestore, page.workspaceId));
  const source = opts.source ?? firestoreFormulaSource(firestore, new Map([[database.id, database]]));
  const next = await computePageFormulas(source, database, page, { timezone, now: opts.now });
  return formulaCacheUpdate(page.computed, next);
}

/** Re-evaluate one row and write the result when it changed. Returns whether it wrote. */
export async function recomputeRowFormulas(firestore: Firestore, database: Database, page: Page, ref: DocumentReference, opts: { timezone?: string; source?: FormulaDataSource } = {}): Promise<boolean> {
  try {
    const update = await formulaUpdateFor(firestore, database, page, opts);
    if (!Object.keys(update).length) return false;
    await ref.update(update);
    return true;
  } catch (err) {
    logger.error('formula evaluation failed', { pageId: page.id, databaseId: database.id, message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Evaluate and write a batch of row snapshots. */
async function recomputeDocs(firestore: Firestore, database: Database, docs: FirebaseFirestore.QueryDocumentSnapshot[], source: FormulaDataSource, timezoneFor: (page: Page) => Promise<string>): Promise<number> {
  const batch = firestore.batch();
  let writes = 0;
  for (const d of docs) {
    const page = { ...(d.data() as Page), id: d.id };
    try {
      const update = await formulaUpdateFor(firestore, database, page, { timezone: await timezoneFor(page), source });
      if (!Object.keys(update).length) continue;
      batch.update(d.ref, update);
      writes++;
    } catch (err) {
      logger.warn('formula evaluation failed', { pageId: page.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (writes) await batch.commit();
  return writes;
}

export const wsFormulasOnDatabaseUpdated = onDocumentUpdated(
  { document: `${COLLECTIONS.databases}/{databaseId}`, region: REGION, timeoutSeconds: 540, memory: '512MiB' },
  async (event) => {
    const before = event.data?.before.data() as Database | undefined;
    const after = event.data?.after.data() as Database | undefined;
    if (!before || !after) return;
    const beforeSig = formulaSchemaSignature(before.properties ?? {});
    const afterSig = formulaSchemaSignature(after.properties ?? {});
    if (beforeSig === afterSig) return;
    const firestore = db();
    const database = { ...after, id: event.params.databaseId } as Database;
    const timezone = await workspaceTimezoneFor(firestore, database.workspaceId);
    const source = firestoreFormulaSource(firestore, new Map([[database.id, database]]));
    let last: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    let scanned = 0;
    let written = 0;
    while (scanned < MAX_ROWS_PER_SCHEMA_CHANGE) {
      let q = firestore.collection(COLLECTIONS.pages).where('databaseId', '==', database.id).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      last = snap.docs[snap.docs.length - 1];
      scanned += snap.size;
      // A database without formulas any more clears the cached values (whole-map writes).
      written += await recomputeDocs(firestore, database, snap.docs, source, async () => timezone);
      if (snap.size < PAGE_SIZE) break;
    }
    logger.info('formulas re-evaluated after schema change', { databaseId: database.id, scanned, written, hasFormulas: hasFormulas(database.properties) });
  }
);

/**
 * Nightly at 00:05 Africa/Lagos: formulas using now()/today() are re-evaluated so filters,
 * sorts and automations on them see today's values. (Workspaces in other time zones get the
 * refresh at Lagos midnight; the browser always evaluates live.)
 */
export const wsFormulasNightly = onSchedule(
  { schedule: 'every day 00:05', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const firestore = db();
    const databases = new Map<string, Database | null>();
    const source = firestoreFormulaSource(firestore, databases);
    let last: FirebaseFirestore.QueryDocumentSnapshot | null = null;
    let scanned = 0;
    let written = 0;
    for (let round = 0; round < 200; round++) {
      let q = firestore.collection(COLLECTIONS.pages).where('computed.timeDependent', '==', true).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      last = snap.docs[snap.docs.length - 1];
      scanned += snap.size;
      const byDb = new Map<string, FirebaseFirestore.QueryDocumentSnapshot[]>();
      for (const d of snap.docs) {
        const dbId = d.get('databaseId') as string | null;
        if (dbId) byDb.set(dbId, [...(byDb.get(dbId) ?? []), d]);
      }
      for (const [dbId, docs] of byDb) {
        const database = await source.getDatabase(dbId);
        if (!database) continue;
        written += await recomputeDocs(firestore, database, docs, source, (page) => workspaceTimezoneFor(firestore, page.workspaceId));
      }
      if (snap.size < PAGE_SIZE) break;
    }
    logger.info('wsFormulasNightly finished', { scanned, written });
  }
);
