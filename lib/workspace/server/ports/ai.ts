/**
 * AI port for the automations "AI autofill" action (notionprd.md §9.2.3). Same logic as the
 * row trigger and the Generate button (lib/workspace/core/ai/autofill.ts): workspace and
 * teamspace switches, inherited "AI excluded", monthly limits (charged to the workspace and
 * the row's last editor), source-hash skip — which is also what keeps a property_edited
 * automation from looping on the value it just wrote.
 *
 * No `server-only` import and relative imports only: the Cloud Functions bundle uses this
 * file too. The Admin SDK default app is initialised by then in both runtimes.
 */
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import type { AiPort } from '../../core/ports';
import { autofillFailure, runAutofillWithFirestore } from '../../core/ai/autofill';

export const aiPort: AiPort = {
  async autofill({ page, propertyIds }) {
    let bucket: ReturnType<ReturnType<typeof getStorage>['bucket']> | null = null;
    try {
      bucket = getStorage().bucket();
    } catch {
      bucket = null; // no default bucket configured: fall back to the stored preview text
    }
    const outcomes = await runAutofillWithFirestore(getFirestore(), bucket, {
      page,
      propertyIds: propertyIds.length ? propertyIds : undefined,
      actorUid: page.lastEditedBy || null,
      principals: null,
      force: false,
    });
    const failed = autofillFailure(outcomes);
    if (failed) throw new Error(failed.message || 'AI autofill failed.');
  },
};
