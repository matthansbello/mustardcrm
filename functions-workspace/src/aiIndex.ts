/**
 * Phase 4: search index for Ask the workspace (notionprd.md §9.2.2). Re-exported from ./index.ts.
 *
 * - wsAiIndexOnPageWritten: page writes that can change the index (title, properties, content
 *   save → lastEditedAt, AI exclusion, trash, ACL, move) schedule a debounced re-index in
 *   ws_ai_index/{pageId}; a purged page loses its chunks at once. Turning "AI excluded" on/off
 *   re-queues the whole subtree (the flag is inherited).
 * - wsAiIndexOnTeamspaceUpdated: the teamspace AI switch re-queues the teamspace's pages.
 * - wsAiIndexWorker: every 2 minutes, embeds due pages (only when their text hash changed).
 *
 * All the logic lives in lib/workspace/core/ai/indexer.ts (shared with the admin rebuild route).
 * Needs the GEMINI_API_KEY secret (or WS_AI_FAKE=1 in the emulator).
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onDocumentUpdated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getAiProvider } from '../../lib/workspace/core/ai';
import { deletePageChunks, enqueueMany, enqueuePageIndex, indexRelevantChange, processIndexQueue } from '../../lib/workspace/core/ai/indexer';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import type { Page, Teamspace } from '../../lib/workspace/shared/types';

const REGION = 'us-central1';
const db = (): Firestore => getFirestore();
const AI_SECRETS = process.env.WS_AI_FAKE === '1' ? [] : ['GEMINI_API_KEY'];

export const wsAiIndexOnPageWritten = onDocumentWritten({ document: `${COLLECTIONS.pages}/{pageId}`, region: REGION }, async (event) => {
  const pageId = event.params.pageId;
  const before = event.data?.before.exists ? (event.data.before.data() as Page) : null;
  const after = event.data?.after.exists ? (event.data.after.data() as Page) : null;
  const firestore = db();
  if (!after) {
    await deletePageChunks(firestore, pageId, { dropState: true });
    return;
  }
  if (!indexRelevantChange(before, after)) return;
  await enqueuePageIndex(firestore, { id: pageId, workspaceId: after.workspaceId });
  if (before && !!before.aiExcluded !== !!after.aiExcluded) {
    const below = await firestore.collection(COLLECTIONS.pages).where('ancestorIds', 'array-contains', pageId).select('workspaceId').limit(5000).get();
    const n = await enqueueMany(firestore, below.docs.map((d) => ({ id: d.id, workspaceId: String(d.get('workspaceId')) })));
    logger.info('AI exclusion changed: subtree re-queued', { pageId, pages: n });
  }
});

export const wsAiIndexOnTeamspaceUpdated = onDocumentUpdated({ document: `${COLLECTIONS.teamspaces}/{teamspaceId}`, region: REGION }, async (event) => {
  const before = event.data?.before.data() as Teamspace | undefined;
  const after = event.data?.after.data() as Teamspace | undefined;
  if (!before || !after || (before.aiEnabled !== false) === (after.aiEnabled !== false)) return;
  const firestore = db();
  const pages = await firestore
    .collection(COLLECTIONS.pages)
    .where('workspaceId', '==', after.workspaceId)
    .where('teamspaceId', '==', event.params.teamspaceId)
    .select('workspaceId')
    .limit(10_000)
    .get();
  const n = await enqueueMany(firestore, pages.docs.map((d) => ({ id: d.id, workspaceId: after.workspaceId })));
  logger.info('Teamspace AI switch changed: pages re-queued', { teamspaceId: event.params.teamspaceId, pages: n });
});

export const wsAiIndexWorker = onSchedule(
  { schedule: 'every 2 minutes', timeZone: DEFAULT_TIMEZONE, region: REGION, secrets: AI_SECRETS, timeoutSeconds: 120, memory: '512MiB' },
  async () => {
    let provider;
    try {
      provider = getAiProvider();
    } catch {
      return; // No model configured: nothing to do (pages stay queued).
    }
    const counts = await processIndexQueue({ db: db(), bucket: getStorage().bucket(), provider }, { limit: 60, budgetMs: 100_000 });
    if (Object.keys(counts).length) logger.info('wsAiIndexWorker finished', counts);
  }
);
