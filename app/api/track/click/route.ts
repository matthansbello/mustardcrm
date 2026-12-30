import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { FieldValue } from 'firebase-admin/firestore';
import { resolveTrackedSend } from '@/lib/email/trackingEvent';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get('targetUrl') || '';
  let destination = new URL('/', request.url).toString();

  try {
    // A click only counts, and only redirects off-site, for a link of a real send (signed
    // links for new emails). Anything else lands on the app instead: no open redirect.
    const send = targetUrl ? await resolveTrackedSend(searchParams, targetUrl) : null;
    if (send) {
      const { orgId, eventId, sequenceId, contactId } = send;
      const parsed = new URL(targetUrl);
      // Only forward to ordinary web links (never javascript:, data: or other schemes).
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') destination = parsed.toString();

      const clickEventId = `click_${eventId}_${Date.now()}`;
      await adminDb
        .collection('organizations')
        .doc(orgId)
        .collection('emailEvents')
        .doc(clickEventId)
        .set({
          id: clickEventId,
          orgId,
          sequenceId,
          contactId,
          type: 'click',
          timestamp: new Date().toISOString(),
          metadata: { parentEventId: eventId, targetUrl },
        });

      if (sequenceId) {
        await adminDb
          .collection('organizations')
          .doc(orgId)
          .collection('sequences')
          .doc(sequenceId)
          .update({ 'stats.clicked': FieldValue.increment(1) });
      }

      await adminDb
        .collection('organizations')
        .doc(orgId)
        .collection('stats')
        .doc('summary')
        .set({ clicks: FieldValue.increment(1), updatedAt: new Date().toISOString() }, { merge: true });
    }
  } catch (error) {
    console.warn('Error logging click redirect:', error);
  }

  return NextResponse.redirect(destination, 302);
}
