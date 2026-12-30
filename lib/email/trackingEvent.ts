import { adminDb } from '@/lib/firebase/admin';
import { trackingSignatureValid } from './tracking';

export interface TrustedSend {
  orgId: string;
  eventId: string;
  sequenceId: string;
  contactId: string;
}

const ID = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * Resolve a tracking request to the real "sent" event it belongs to, or null when it can't be
 * trusted. Sequence and contact come from the stored event, never from the query string.
 * Emails sent with signed links require a valid signature; older emails (no `signedLinks`)
 * are accepted on the event id alone so links already in inboxes keep working.
 */
export async function resolveTrackedSend(params: URLSearchParams, target: string): Promise<TrustedSend | null> {
  const eventId = params.get('eventId') || '';
  const orgId = params.get('orgId') || '';
  if (!ID.test(eventId) || !ID.test(orgId)) return null;
  const snap = await adminDb.collection('organizations').doc(orgId).collection('emailEvents').doc(eventId).get();
  const sent = snap.data();
  if (!snap.exists || !sent || sent.type !== 'sent') return null;
  if (sent.signedLinks && !trackingSignatureValid(eventId, target, params.get('sig'))) return null;
  return { orgId, eventId, sequenceId: String(sent.sequenceId || ''), contactId: String(sent.contactId || '') };
}
