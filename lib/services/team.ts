import {
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  writeBatch,
  limit,
} from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { User, UserRole, Invite } from '@/types';
import { crmPost } from './contactAccess';

export async function getTeammates(orgId: string): Promise<User[]> {
  try {
    const usersRef = collection(db, `organizations/${orgId}/users`);
    const snapshot = await getDocs(usersRef);
    const users: User[] = [];
    snapshot.forEach((docSnap) => {
      const u = docSnap.data() as User;
      if (u.status !== 'inactive') {
        users.push(u);
      }
    });
    return users;
  } catch (error) {
    console.error('Error fetching teammates:', error);
    return [];
  }
}

/**
 * Invite a teammate by email. Creates invite + placeholder user doc.
 * When they sign in with Google, syncUserProfile claims the invite.
 */
export async function inviteTeammate(
  orgId: string,
  email: string,
  role: UserRole,
  invitedBy: string
): Promise<{ user: User; invite: Invite }> {
  const normalizedEmail = email.toLowerCase().trim();
  const now = new Date().toISOString();
  const inviteId = `inv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const placeholderId = `pending_${btoa(normalizedEmail).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`;

  // Prevent duplicate active invites
  const existingQ = query(
    collection(db, `organizations/${orgId}/invites`),
    where('email', '==', normalizedEmail),
    where('status', '==', 'pending'),
    limit(1)
  );
  const existing = await getDocs(existingQ);
  if (!existing.empty) {
    throw new Error('An invite is already pending for this email');
  }

  const invite: Invite = {
    id: inviteId,
    orgId,
    email: normalizedEmail,
    role,
    invitedBy,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, `organizations/${orgId}/invites`, inviteId), invite);
  await setDoc(doc(db, 'invites_index', inviteId), {
    ...invite,
    orgId,
  });

  const newUser: User = {
    id: placeholderId,
    orgId,
    email: normalizedEmail,
    displayName: normalizedEmail.split('@')[0],
    role,
    status: 'invited',
    inboxStatus: 'disconnected',
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, `organizations/${orgId}/users`, placeholderId), newUser);

  return { user: newUser, invite };
}

export async function bulkInviteTeammates(
  orgId: string,
  rows: { email: string; role: UserRole; displayName?: string }[],
  invitedBy: string
): Promise<{ invited: number; skipped: number; errors: string[] }> {
  let invited = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const row of rows) {
    try {
      await inviteTeammate(orgId, row.email, row.role, invitedBy);
      invited++;
    } catch (err: unknown) {
      skipped++;
      errors.push(
        `${row.email}: ${err instanceof Error ? err.message : 'failed'}`
      );
    }
  }

  return { invited, skipped, errors };
}

/**
 * Deactivate a teammate and hand their contacts and deals to `reassignedOwnerId`. Runs on
 * the server (/api/crm/team/deactivate): contacts are per-person, so a manager can't rewrite
 * contacts that aren't shared with them, and the server also ends the person's sessions.
 */
export async function deactivateTeammate(
  _orgId: string,
  userId: string,
  reassignedOwnerId: string
): Promise<void> {
  await crmPost('/api/crm/team/deactivate', { userId, reassignTo: reassignedOwnerId });
}
