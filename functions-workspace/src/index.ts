/**
 * Mustard Workspace Cloud Functions — codebase "workspace" (notionprd.md §1, ground rule 4).
 * Deployed separately from the CRM's "default" codebase:
 *   firebase deploy --only functions:workspace
 *
 * Collection names and Storage paths mirror lib/workspace/shared/config.ts; keep them in sync.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

if (!getApps().length) initializeApp();

const PAGES = 'ws_pages';
const DATABASES = 'ws_databases';
const VIEWS = 'ws_views';
const TRASH_RETENTION_DAYS = 30;
const BATCH_LIMIT = 400;

interface TrashedPage {
  id: string;
  workspaceId: string;
  deletedAt: string | null;
  deletedWithId?: string | null;
}

/**
 * Daily: permanently delete pages that have been in the trash for TRASH_RETENTION_DAYS.
 * Each deletion "root" (the page a user trashed) is purged with its subtree, hosted
 * databases, views, Yjs snapshots, version files and uploads — the same steps as
 * purgeTree() in lib/workspace/server/pages.ts.
 */
export const wsPurgeTrash = onSchedule(
  { schedule: 'every day 03:00', timeZone: 'Africa/Lagos', region: 'us-central1', timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const db = getFirestore();
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 86_400_000).toISOString();
    let purged = 0;
    let roots = 0;

    // Pages are visited in pages of 200; purged ones disappear from the next query.
    for (let round = 0; round < 50; round++) {
      const snap = await db.collection(PAGES).where('deletedAt', '<', cutoff).orderBy('deletedAt').limit(200).get();
      if (snap.empty) break;
      const batch = snap.docs.map((d) => ({ ...(d.data() as TrashedPage), id: d.id }));
      const ids = new Set(batch.map((p) => p.id));
      let progressed = false;
      for (const page of batch) {
        // A descendant goes with its root, unless the root is gone or no longer trashed.
        if (page.deletedWithId && page.deletedWithId !== page.id) {
          if (ids.has(page.deletedWithId)) continue;
          const root = await db.collection(PAGES).doc(page.deletedWithId).get();
          if (root.exists && root.get('deletedAt')) continue;
        }
        purged += await purgeTree(db, page);
        roots++;
        progressed = true;
      }
      if (!progressed) break;
    }
    logger.info('wsPurgeTrash finished', { roots, purged, cutoff });
  }
);

async function purgeTree(db: Firestore, page: TrashedPage): Promise<number> {
  const descendants = (await db.collection(PAGES).where('ancestorIds', 'array-contains', page.id).get()).docs.map(
    (d) => ({ ...(d.data() as TrashedPage), id: d.id })
  );
  const all = [page, ...descendants];
  const pageIds = all.map((p) => p.id);

  const databaseIds = new Set<string>();
  for (let i = 0; i < pageIds.length; i += 30) {
    const snap = await db.collection(DATABASES).where('containerPageId', 'in', pageIds.slice(i, i + 30)).get();
    snap.docs.forEach((d) => databaseIds.add(d.id));
  }

  const refs: FirebaseFirestore.DocumentReference[] = [];
  for (const databaseId of databaseIds) {
    const views = await db.collection(VIEWS).where('databaseId', '==', databaseId).get();
    views.docs.forEach((v) => refs.push(v.ref));
    refs.push(db.collection(DATABASES).doc(databaseId));
  }
  for (const p of all) refs.push(db.collection(PAGES).doc(p.id));
  for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    refs.slice(i, i + BATCH_LIMIT).forEach((r) => batch.delete(r));
    await batch.commit();
  }

  const bucket = getStorage().bucket();
  await Promise.all(
    all.map(async (p) => {
      await bucket.file(`ydocs/${p.id}/snapshot.bin`).delete({ ignoreNotFound: true }).catch(() => undefined);
      await bucket.deleteFiles({ prefix: `uploads/${p.workspaceId}/${p.id}/` }).catch(() => undefined);
      await bucket.deleteFiles({ prefix: `versions/${p.id}/` }).catch(() => undefined);
    })
  );
  return all.length;
}
