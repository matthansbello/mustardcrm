import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  writeBatch,
  onSnapshot,
  orderBy,
  limit,
  getCountFromServer,
  Unsubscribe,
} from 'firebase/firestore';
import { db } from '@/lib/firebase/client';
import { Contact, ActivityItem } from '@/types';
import { contactScope, lookupContactEmails, visibilityFor } from './contactAccess';

// Every query below is limited to the contacts the signed-in person may see (ADR-021).

export function subscribeContacts(
  orgId: string,
  onData: (contacts: Contact[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const contactsRef = collection(db, `organizations/${orgId}/contacts`);
  const q = query(contactsRef, ...contactScope(), orderBy('createdAt', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const contacts: Contact[] = [];
      snapshot.forEach((docSnap) => {
        contacts.push(docSnap.data() as Contact);
      });
      onData(contacts);
    },
    (error) => {
      console.error('Contacts subscription error:', error);
      onError?.(error);
    }
  );
}

export async function getContacts(orgId: string): Promise<Contact[]> {
  try {
    const contactsRef = collection(db, `organizations/${orgId}/contacts`);
    const snapshot = await getDocs(query(contactsRef, ...contactScope(), orderBy('createdAt', 'desc')));
    const contacts: Contact[] = [];
    snapshot.forEach((docSnap) => {
      contacts.push(docSnap.data() as Contact);
    });
    return contacts;
  } catch (error) {
    console.error('Error fetching contacts:', error);
    return [];
  }
}

/** Is this email already a contact, anyone's? (Checked on the server: you can't see every contact.) */
export async function checkDuplicateEmail(_orgId: string, email: string): Promise<boolean> {
  if (!email || !email.includes('@')) return false;
  try {
    const normalizedEmail = email.toLowerCase().trim();
    return (await lookupContactEmails([normalizedEmail])).has(normalizedEmail);
  } catch (error) {
    console.warn('Duplicate check fallback:', error);
    return false;
  }
}

export async function getContactActivity(
  orgId: string,
  contactId: string
): Promise<ActivityItem[]> {
  try {
    const activityRef = collection(
      db,
      `organizations/${orgId}/contacts/${contactId}/activity`
    );
    const snap = await getDocs(query(activityRef, orderBy('timestamp', 'desc'), limit(50)));
    const items: ActivityItem[] = [];
    snap.forEach((d) => items.push(d.data() as ActivityItem));
    return items;
  } catch (error) {
    console.error('Error fetching activity:', error);
    return [];
  }
}

export function subscribeContactActivity(
  orgId: string,
  contactId: string,
  onData: (items: ActivityItem[]) => void
): Unsubscribe {
  const activityRef = collection(
    db,
    `organizations/${orgId}/contacts/${contactId}/activity`
  );
  const q = query(activityRef, orderBy('timestamp', 'desc'), limit(50));
  return onSnapshot(q, (snap) => {
    const items: ActivityItem[] = [];
    snap.forEach((d) => items.push(d.data() as ActivityItem));
    onData(items);
  });
}

export async function createContact(
  orgId: string,
  contactData: Omit<Contact, 'id' | 'orgId' | 'createdAt' | 'updatedAt'>
): Promise<Contact> {
  const contactId = `contact_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const now = new Date().toISOString();

  const newContact: Contact = {
    ...contactData,
    id: contactId,
    orgId,
    visibleTo: visibilityFor(contactData.ownerId, contactData.visibleTo),
    email: contactData.email.toLowerCase().trim(),
    tags: contactData.tags || [],
    customFields: contactData.customFields || {},
    createdAt: now,
    updatedAt: now,
  };

  const contactRef = doc(db, `organizations/${orgId}/contacts`, contactId);
  await setDoc(contactRef, newContact);

  const activityId = `act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const activityRef = doc(
    db,
    `organizations/${orgId}/contacts/${contactId}/activity`,
    activityId
  );
  const initialActivity: ActivityItem = {
    id: activityId,
    contactId,
    type: 'contact_created',
    title: 'Contact Created',
    description: 'Added manually',
    timestamp: now,
    actorId: contactData.ownerId,
  };
  await setDoc(activityRef, initialActivity);

  return newContact;
}

export async function batchCreateContacts(
  orgId: string,
  contacts: Omit<Contact, 'id' | 'orgId' | 'createdAt' | 'updatedAt'>[],
  onProgress?: (processed: number, total: number) => void
): Promise<number> {
  const chunkSize = 400;
  let processed = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < contacts.length; i += chunkSize) {
    const batch = writeBatch(db);
    const chunk = contacts.slice(i, i + chunkSize);

    chunk.forEach((c, idx) => {
      const contactId = `contact_${Date.now()}_${i}_${idx}_${Math.random().toString(36).substring(2, 7)}`;
      const contactRef = doc(db, `organizations/${orgId}/contacts`, contactId);
      batch.set(contactRef, {
        ...c,
        id: contactId,
        orgId,
        visibleTo: visibilityFor(c.ownerId, c.visibleTo),
        email: c.email.toLowerCase().trim(),
        tags: c.tags || [],
        customFields: c.customFields || {},
        createdAt: now,
        updatedAt: now,
      });
    });

    await batch.commit();
    processed += chunk.length;
    onProgress?.(processed, contacts.length);
  }

  return processed;
}

/**
 * Which of these emails are already contacts (anyone's), mapped to the contact id when you
 * can see that contact and to null when it belongs to someone else. Checked on the server,
 * because you can't see every contact. Throws on failure — callers use this to avoid
 * duplicates, so silently returning nothing would be unsafe.
 */
export async function getExistingEmailIndex(_orgId: string, emails: string[]): Promise<Map<string, string | null>> {
  const clean = [...new Set(emails.map((e) => e.toLowerCase().trim()).filter((e) => e.includes('@')))];
  return clean.length ? lookupContactEmails(clean) : new Map();
}

export async function getContactById(
  orgId: string,
  contactId: string
): Promise<Contact | null> {
  const snap = await getDoc(doc(db, `organizations/${orgId}/contacts`, contactId));
  return snap.exists() ? (snap.data() as Contact) : null;
}

/** Number of contacts you can see (server-side count, no documents downloaded). */
export async function countContacts(orgId: string): Promise<number> {
  const snap = await getCountFromServer(query(collection(db, `organizations/${orgId}/contacts`), ...contactScope()));
  return snap.data().count;
}

/**
 * Change who owns and who can see a contact (ADR-021). Only its owner or an admin may; the
 * Firestore rules check that, and that the owner always stays able to see it.
 */
export async function setContactAccess(
  orgId: string,
  contactId: string,
  access: { ownerId: string; sharedWith: string[] }
): Promise<void> {
  await updateDoc(doc(db, `organizations/${orgId}/contacts`, contactId), {
    ownerId: access.ownerId,
    visibleTo: visibilityFor(access.ownerId, access.sharedWith),
    updatedAt: new Date().toISOString(),
  });
}
