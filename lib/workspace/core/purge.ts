/**
 * Permanent deletion of a page tree: shared by "Delete forever" (Next.js route) and the
 * daily trash purge (functions-workspace). Framework-free; Admin SDK types only.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, uploadFolder, ydocSnapshotPath } from '../shared/config';
import type { WsBucket } from './snapshot';

interface PurgeablePage {
  id: string;
  workspaceId: string;
}

/** Records keyed by `pageId` that go with a page. */
const PAGE_RECORDS = [
  COLLECTIONS.versions,
  COLLECTIONS.threads,
  COLLECTIONS.comments,
  COLLECTIONS.activity,
  COLLECTIONS.notifications,
  COLLECTIONS.favorites,
  COLLECTIONS.recents,
  COLLECTIONS.pageViewers,
  // Phase 4: search-index chunks and index state (Ask the workspace).
  COLLECTIONS.embeddings,
  COLLECTIONS.aiIndex,
] as const;

async function deleteRefs(db: Firestore, refs: DocumentReference[]) {
  for (let i = 0; i < refs.length; i += 450) {
    const batch = db.batch();
    refs.slice(i, i + 450).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}

/** Delete a page, its descendants, hosted databases and views, related records and files. */
export async function purgePageTree(db: Firestore, bucket: WsBucket, page: PurgeablePage): Promise<number> {
  const pages = db.collection(COLLECTIONS.pages);
  const descendants = (await pages.where('ancestorIds', 'array-contains', page.id).get()).docs.map((d) => ({ id: d.id, workspaceId: String(d.get('workspaceId')) }));
  const all = [page, ...descendants];
  const pageIds = all.map((p) => p.id);

  const refs: DocumentReference[] = [];
  for (let i = 0; i < pageIds.length; i += 30) {
    const chunk = pageIds.slice(i, i + 30);
    const dbs = await db.collection(COLLECTIONS.databases).where('containerPageId', 'in', chunk).get();
    for (const d of dbs.docs) {
      const views = await db.collection(COLLECTIONS.views).where('databaseId', '==', d.id).get();
      views.docs.forEach((v) => refs.push(v.ref));
      refs.push(d.ref);
    }
    for (const col of PAGE_RECORDS) {
      const snap = await db.collection(col).where('pageId', 'in', chunk).select().get();
      snap.docs.forEach((d) => refs.push(d.ref));
    }
    chunk.forEach((id) => refs.push(db.collection(COLLECTIONS.pageStats).doc(id)));
  }
  for (const p of all) refs.push(pages.doc(p.id));
  await deleteRefs(db, refs);

  await Promise.all(
    all.map(async (p) => {
      await bucket.file(ydocSnapshotPath(p.id)).delete({ ignoreNotFound: true }).catch(() => undefined);
      await bucket.deleteFiles({ prefix: `${uploadFolder(p.workspaceId, p.id)}/` }).catch(() => undefined);
      await bucket.deleteFiles({ prefix: `versions/${p.id}/` }).catch(() => undefined);
    })
  );
  return all.length;
}
