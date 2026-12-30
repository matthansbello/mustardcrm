import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { CrmHttpError, getCrmContext, handleCrm, isCrmAdmin, isCrmManager } from '@/lib/security/crmContext';

/**
 * Deactivate a teammate and hand their contacts and deals to someone else.
 * Runs on the server because a manager can't see (or rewrite) contacts that aren't shared
 * with them (ADR-021). It also ends the person's sessions and suspends their Docs &
 * Workspace membership straight away instead of waiting for their next request.
 */
export async function POST(request: Request) {
  return handleCrm('team.deactivate', async () => {
    const ctx = await getCrmContext(request);
    if (!isCrmManager(ctx)) throw new CrmHttpError(403, 'Only admins and managers can deactivate teammates.', 'forbidden');
    const body = (await request.json().catch(() => null)) as { userId?: unknown; reassignTo?: unknown } | null;
    const userId = typeof body?.userId === 'string' ? body.userId : '';
    const reassignTo = typeof body?.reassignTo === 'string' ? body.reassignTo : '';
    if (!userId || !reassignTo) throw new CrmHttpError(400, 'Send { userId, reassignTo }.', 'bad_request');
    if (userId === ctx.uid) throw new CrmHttpError(400, 'You can’t deactivate yourself.', 'bad_request');
    if (userId === reassignTo) throw new CrmHttpError(400, 'Choose someone else to take over their records.', 'bad_request');

    const db = ctx.admin.adminDb;
    const org = db.collection('organizations').doc(ctx.orgId);
    const [target, heir] = await Promise.all([org.collection('users').doc(userId).get(), org.collection('users').doc(reassignTo).get()]);
    if (!target.exists) throw new CrmHttpError(404, 'That teammate doesn’t exist.', 'not_found');
    if (target.get('role') === 'admin' && !isCrmAdmin(ctx)) throw new CrmHttpError(403, 'Only admins can deactivate an admin.', 'forbidden');
    if (!heir.exists || heir.get('status') !== 'active') throw new CrmHttpError(400, 'Records can only go to an active teammate.', 'bad_request');

    const now = new Date().toISOString();
    await target.ref.update({ status: 'inactive', inboxStatus: 'disconnected', updatedAt: now });

    const [contacts, deals] = await Promise.all([
      org.collection('contacts').where('ownerId', '==', userId).get(),
      org.collection('deals').where('ownerId', '==', userId).get(),
    ]);
    const writes: { ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown> }[] = [
      ...contacts.docs.map((d) => {
        const visibleTo = (d.get('visibleTo') as string[] | undefined) || [];
        return {
          ref: d.ref,
          data: { ownerId: reassignTo, visibleTo: [...new Set([reassignTo, ...visibleTo.filter((u) => u !== userId)])], updatedAt: now },
        };
      }),
      ...deals.docs.map((d) => ({ ref: d.ref, data: { ownerId: reassignTo, updatedAt: now } })),
    ];
    for (let i = 0; i < writes.length; i += 400) {
      const batch = db.batch();
      for (const w of writes.slice(i, i + 400)) batch.update(w.ref, w.data);
      await batch.commit();
    }
    // Their remaining shares go too: a deactivated person can't sign in, but keep lists tidy.
    const shared = await org.collection('contacts').where('visibleTo', 'array-contains', userId).get();
    for (let i = 0; i < shared.docs.length; i += 400) {
      const batch = db.batch();
      for (const d of shared.docs.slice(i, i + 400)) batch.update(d.ref, { visibleTo: FieldValue.arrayRemove(userId), updatedAt: now });
      await batch.commit();
    }

    // End their sessions now (ID tokens are checked for revocation server-side) and suspend
    // their workspace membership so Firestore/Storage rules stop serving them too.
    await ctx.admin.adminAuth.revokeRefreshTokens(userId).catch(() => undefined);
    const wsMember = db.collection('ws_members').doc(`${ctx.orgId}_${userId}`);
    if ((await wsMember.get()).exists) await wsMember.set({ status: 'suspended', updatedAt: now, updatedBy: ctx.uid }, { merge: true });

    return NextResponse.json({ ok: true, contacts: contacts.size, deals: deals.size });
  });
}
