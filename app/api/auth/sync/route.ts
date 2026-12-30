import { NextResponse } from 'next/server';
import { describeStartupError, safeErrorSummary } from '@/lib/serverRuntime';
import {
  SHARED_ORG_ID,
  SHARED_ORG_NAME,
  defaultDailyCapForEmail,
  normalizeEmailDomain,
} from '@/lib/auth/domains';
import type { Invite, Organization, User, UserRole } from '@/types';

const ADMIN_EMAILS = new Set(
  (process.env.MUSTARD_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

/**
 * Create or refresh the signed-in user's profile in the shared workspace.
 * Runs server-side so roles can't be chosen by the client.
 *
 * Joining is invite-only (docs/decisions.md, ADR-020):
 * - Existing members sign in as before (deactivated members are refused).
 * - A new person needs a pending invite (or invite placeholder) for their *verified* email;
 *   it decides their role. Anyone in MUSTARD_ADMIN_EMAILS may join as admin.
 * - The very first sign-in, before the organization exists, creates it as admin, but only
 *   for an address in MUSTARD_ADMIN_EMAILS when that list is set.
 * - Everyone else is refused (403 `invite_required`) and their new, empty Firebase Auth
 *   account is deleted, so stray sign-ups don't pile up.
 * Auth: Bearer <Firebase ID token>. Works for every Firebase sign-in provider.
 */
export async function POST(request: Request) {
  // Load the Admin SDK here rather than at the top of the file: if it can't start (old
  // Node.js runtime, broken install), the user gets an explanation instead of an empty 500.
  let admin: typeof import('@/lib/firebase/admin');
  try {
    admin = await import('@/lib/firebase/admin');
  } catch (error) {
    console.error('[auth/sync] Firebase Admin SDK failed to load:', safeErrorSummary(error));
    return NextResponse.json({ error: describeStartupError(error), code: 'server_startup' }, { status: 503 });
  }
  const { adminAuth, adminDb, describeAdminCredentialError } = admin;

  try {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const decoded = await adminAuth.verifyIdToken(authHeader.slice(7), true);
    const uid = decoded.uid;
    const email = (decoded.email || '').toLowerCase().trim();
    // Invites, invite placeholders and MUSTARD_ADMIN_EMAILS grant roles by email address, so
    // they only count for a verified address. Email/password sign-ups aren't verified, and
    // anyone could otherwise register an invitee's (or an admin's) address and take the role.
    const verifiedEmail = decoded.email_verified === true ? email : '';
    const body = await request.json().catch(() => ({}));
    const requestedName =
      typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '';
    const tokenName = typeof decoded.name === 'string' ? decoded.name : '';
    const displayName = tokenName || requestedName || email.split('@')[0] || 'New user';
    const photoURL = typeof decoded.picture === 'string' ? decoded.picture : null;
    const now = new Date().toISOString();
    const orgId = SHARED_ORG_ID;

    const orgRef = adminDb.collection('organizations').doc(orgId);
    const userRef = orgRef.collection('users').doc(uid);

    const result = await adminDb.runTransaction(async (tx) => {
      const [orgSnap, userSnap] = await Promise.all([tx.get(orgRef), tx.get(userRef)]);

      const inviteSnap = verifiedEmail
        ? await tx.get(
            orgRef
              .collection('invites')
              .where('email', '==', verifiedEmail)
              .where('status', '==', 'pending')
              .limit(1)
          )
        : null;
      const placeholderSnap =
        verifiedEmail && !userSnap.exists
          ? await tx.get(orgRef.collection('users').where('email', '==', verifiedEmail).limit(5))
          : null;

      let organization: Organization;
      const isNewOrg = !orgSnap.exists;
      if (isNewOrg) {
        organization = {
          id: orgId,
          name: SHARED_ORG_NAME,
          domain: normalizeEmailDomain(email),
          createdAt: now,
          updatedAt: now,
          settings: {
            defaultDailyCapPerMailbox: defaultDailyCapForEmail(email),
            defaultSendingWindow: { startHour: 9, endHour: 17, timezone: 'America/New_York' },
          },
        };
        tx.set(orgRef, organization);
      } else {
        organization = orgSnap.data() as Organization;
      }

      const inviteDoc = inviteSnap && !inviteSnap.empty ? inviteSnap.docs[0] : null;
      const invite = inviteDoc ? (inviteDoc.data() as Invite) : null;
      const isConfiguredAdmin = !!verifiedEmail && ADMIN_EMAILS.has(verifiedEmail);
      const placeholders = (placeholderSnap?.docs || []).filter(
        (d) => d.id !== uid && (d.data() as User).status === 'invited'
      );

      if (!userSnap.exists) {
        const mayBootstrap = isNewOrg && (ADMIN_EMAILS.size === 0 || isConfiguredAdmin);
        if (!invite && !placeholders.length && !isConfiguredAdmin && !mayBootstrap) {
          return { refused: verifiedEmail ? ('invite_required' as const) : ('email_unverified' as const) };
        }
      }

      let user: User;
      if (userSnap.exists) {
        const existing = userSnap.data() as User;
        if (existing.status === 'inactive') {
          return { deactivated: true as const };
        }
        user = {
          ...existing,
          email: email || existing.email,
          displayName: tokenName || existing.displayName || displayName,
          photoURL: photoURL || existing.photoURL,
          // Existing members keep their role: role changes go through the Team page. An invite
          // (which any member can create) must never change an existing member's role.
          role: isConfiguredAdmin ? 'admin' : existing.role,
          status: 'active',
          updatedAt: now,
        };
        tx.set(userRef, stripUndefined(user), { merge: true });
      } else {
        const placeholderRole = placeholders[0] ? (placeholders[0].data() as User).role : undefined;
        const role: UserRole = isConfiguredAdmin
          ? 'admin'
          : invite?.role || placeholderRole || (isNewOrg ? 'admin' : 'rep');
        user = {
          id: uid,
          orgId,
          email,
          displayName,
          ...(photoURL ? { photoURL } : {}),
          role,
          status: 'active',
          inboxStatus: 'disconnected',
          createdAt: now,
          updatedAt: now,
        };
        tx.set(userRef, user);
        placeholders.forEach((p) => tx.delete(p.ref));
      }

      if (inviteDoc && !userSnap.exists) {
        // The document id, not a client-written `id` field (a missing one used to throw here
        // and lock the invitee out of every sign-in).
        tx.set(inviteDoc.ref, { status: 'accepted', updatedAt: now }, { merge: true });
        tx.set(adminDb.collection('invites_index').doc(inviteDoc.id), { status: 'accepted', updatedAt: now }, { merge: true });
      }

      return { user, organization };
    });

    if ('refused' in result) {
      if (result.refused === 'email_unverified') {
        // Possibly an invitee who signed up with a password and hasn't confirmed it yet: keep
        // the account so the confirmation link still works.
        return NextResponse.json(
          {
            error: `Confirm your email address first: open the link we sent to ${email || 'your inbox'}, then sign in again. Mustard is invite-only, so use the address your invitation was sent to.`,
            code: 'email_unverified',
          },
          { status: 403 }
        );
      }
      await adminAuth.deleteUser(uid).catch(() => undefined);
      return NextResponse.json(
        {
          error: `Mustard is invite-only and there’s no invitation for ${email || 'this account'}. Ask a workspace admin or manager to invite you, then sign in with that address.`,
          code: 'invite_required',
        },
        { status: 403 }
      );
    }

    if ('deactivated' in result) {
      return NextResponse.json(
        { error: 'Your account has been deactivated. Ask a workspace admin to restore access.' },
        { status: 403 }
      );
    }

    if (decoded.orgId !== orgId || decoded.role !== result.user.role) {
      await adminAuth.setCustomUserClaims(uid, { orgId, role: result.user.role });
    }

    return NextResponse.json(result);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Profile sync failed';
    console.error('Profile sync error:', message);
    const credentialProblem = describeAdminCredentialError(error);
    if (credentialProblem) {
      return NextResponse.json({ error: credentialProblem, code: 'server_credentials' }, { status: 503 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function stripUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}
