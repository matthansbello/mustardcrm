import { where, type QueryConstraint } from 'firebase/firestore';
import { auth } from '@/lib/firebase/client';
import { useAuthStore } from '@/lib/store/useAuthStore';
import type { Contact } from '@/types';

/**
 * Contacts are per-person (docs/decisions.md, ADR-021): each contact lists the people who
 * can see it in `visibleTo` (its owner plus anyone it's shared with); admins see them all.
 * Firestore rules enforce this, and a list query is only allowed when it filters on
 * `visibleTo`, so every client query of contacts goes through `contactScope()`.
 */
export function viewer(): { uid: string; isAdmin: boolean } {
  const user = useAuthStore.getState().user;
  return { uid: user?.id || auth.currentUser?.uid || '', isAdmin: user?.role === 'admin' };
}

/** Query constraints that limit a contacts query to what the signed-in person may see. */
export function contactScope(): QueryConstraint[] {
  const v = viewer();
  return v.isAdmin ? [] : [where('visibleTo', 'array-contains', v.uid)];
}

/** Owner first, then everyone it's shared with, without duplicates. */
export function visibilityFor(ownerId: string, sharedWith: string[] = []): string[] {
  return [...new Set([ownerId, ...sharedWith].filter(Boolean))];
}

/** May the signed-in person change who owns or sees this contact? */
export function canManageContact(contact: Pick<Contact, 'ownerId'>): boolean {
  const v = viewer();
  return v.isAdmin || contact.ownerId === v.uid;
}

/** POST to a CRM server route with the signed-in user's ID token. */
export async function crmPost<T>(path: string, body: unknown): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error('Sign in to continue.');
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `The server returned an error (HTTP ${res.status}).`);
  return data;
}

/** Which of these emails already belong to a contact (anyone's)? id only when visible to you. */
export async function lookupContactEmails(emails: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < emails.length; i += 5000) {
    const { existing } = await crmPost<{ existing: { email: string; contactId: string | null }[] }>('/api/crm/contacts/lookup', {
      emails: emails.slice(i, i + 5000),
    });
    for (const e of existing) out.set(e.email, e.contactId);
  }
  return out;
}
