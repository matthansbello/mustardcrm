/**
 * What happens after a page's content is stored (notionprd.md §5 "Derived data on store"):
 * refresh derived metadata, take a version every 10 minutes of editing, add an "edited"
 * entry to the Updates feed (one per person per 10 minutes) and notify newly @mentioned
 * people. Shared by the HTTP content route and the collab server.
 */
import type * as Y from 'yjs';
import { COLLECTIONS, VERSION_INTERVAL_MS } from '../shared/config';
import type { Page } from '../shared/types';
import { deriveContent } from './derive';
import { notify, recordActivity, saveVersion, versionDue, type CoreEnv } from './records';
import type { WsBucket } from './snapshot';

export async function afterContentSaved(
  env: CoreEnv,
  bucket: WsBucket,
  input: { page: Page; uid: string; doc: Y.Doc; state: Uint8Array }
): Promise<{ newMentions: string[] }> {
  const { db } = env;
  const { page, uid, doc, state } = input;
  const derived = deriveContent(doc);
  const now = new Date().toISOString();

  await db.collection(COLLECTIONS.pages).doc(page.id).update({
    plainTextPreview: derived.plainTextPreview,
    linkedPageIds: derived.linkedPageIds,
    mentionedUserIds: derived.mentionedUserIds,
    lastEditedAt: now,
    lastEditedBy: uid,
    updatedAt: now,
    updatedBy: uid,
  });

  const previous = new Set(page.mentionedUserIds || []);
  const newMentions = derived.mentionedUserIds.filter((id) => !previous.has(id) && id !== uid);

  await Promise.all([
    versionDue(page) ? saveVersion(db, bucket, { workspaceId: page.workspaceId, pageId: page.id, uid, state }).catch((err) => console.error('[ws] version', err)) : null,
    recordActivity(db, { workspaceId: page.workspaceId, pageId: page.id, actorId: uid, kind: 'edited', coalesceMs: VERSION_INTERVAL_MS }).catch(() => undefined),
    newMentions.length
      ? notify(env, {
          workspaceId: page.workspaceId,
          recipientIds: newMentions,
          type: 'mention',
          actorId: uid,
          page,
          payload: { text: derived.plainTextPreview.slice(0, 160) },
        }).catch((err) => console.error('[ws] mention notify', err))
      : null,
  ]);
  return { newMentions };
}
