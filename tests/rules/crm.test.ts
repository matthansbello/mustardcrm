// CRM rules: membership, invite-only invitations (ADR-020) and per-person contacts (ADR-021).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { U, fs, makeEnv, seed } from './helpers';

let env: RulesTestEnvironment;
const ORG = 'organizations/org_mustard';
const ADMIN = 'u_crm_admin';
const MGR = 'u_crm_mgr';
const REP2 = 'u_crm_rep2';

beforeAll(async () => {
  env = await makeEnv();
});
afterAll(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await seed(env);
});

const contact = (uid: string | null, id: string) => doc(fs(env, uid), `${ORG}/contacts/${id}`);
const contacts = (uid: string | null) => collection(fs(env, uid), `${ORG}/contacts`);
const mine = (uid: string) => query(contacts(uid), where('visibleTo', 'array-contains', uid));
const newContact = (id: string, ownerId: string, visibleTo: string[] = [ownerId]) => ({
  id,
  orgId: 'org_mustard',
  email: `${id}@x.com`,
  ownerId,
  visibleTo,
});

describe('CRM membership', () => {
  it('non-members, suspended members and workspace-only users are denied', async () => {
    for (const uid of ['u_crm_suspended', U.alice, U.owner, null]) {
      await assertFails(getDoc(contact(uid, 'x')));
      await assertFails(getDocs(contacts(uid)));
      await assertFails(getDoc(doc(fs(env, uid), ORG)));
    }
  });

  it('tokens are server-only', async () => {
    await assertFails(getDoc(doc(fs(env, U.crm), `tokens/${U.crm}`)));
    await assertFails(setDoc(doc(fs(env, U.crm), `tokens/${U.crm}`), { accessToken: 'x' }));
  });

  it('a rep cannot promote themselves', async () => {
    await assertFails(updateDoc(doc(fs(env, U.crm), `${ORG}/users/${U.crm}`), { role: 'admin' }));
  });
});

describe('per-person contacts (ADR-021)', () => {
  it('a rep sees their own and shared contacts, not other people’s', async () => {
    await assertSucceeds(getDoc(contact(U.crm, 'x')));
    await assertSucceeds(getDoc(contact(U.crm, 'z')));
    await assertFails(getDoc(contact(U.crm, 'y')));
    await assertFails(getDoc(contact(U.crm, 'legacy'))); // not backfilled yet → admin-only
  });

  it('list queries must filter on visibleTo; the filtered query returns only visible contacts', async () => {
    await assertFails(getDocs(contacts(U.crm)));
    await assertFails(getDocs(query(contacts(U.crm), where('email', '==', 'y@x.com'))));
    const snap = await assertSucceeds(getDocs(mine(U.crm)));
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['x', 'z']);
    await assertFails(getDocs(query(contacts(U.crm), where('visibleTo', 'array-contains', REP2))));
  });

  it('managers are limited like reps; admins see everything', async () => {
    await assertFails(getDoc(contact(MGR, 'y')));
    await assertFails(getDocs(contacts(MGR)));
    await assertSucceeds(getDocs(contacts(ADMIN)));
    await assertSucceeds(getDoc(contact(ADMIN, 'legacy')));
  });

  it('activity follows the contact', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.crm), `${ORG}/contacts/z/activity/a1`)));
    await assertFails(getDoc(doc(fs(env, U.crm), `${ORG}/contacts/y/activity/a1`)));
    await assertFails(setDoc(doc(fs(env, U.crm), `${ORG}/contacts/y/activity/a2`), { id: 'a2' }));
    await assertSucceeds(getDoc(doc(fs(env, ADMIN), `${ORG}/contacts/y/activity/a1`)));
  });

  it('create: you own what you create and can see it; admins may assign an owner', async () => {
    await assertSucceeds(setDoc(contact(U.crm, 'n1'), newContact('n1', U.crm)));
    await assertSucceeds(setDoc(contact(U.crm, 'n2'), newContact('n2', U.crm, [U.crm, REP2])));
    await assertFails(setDoc(contact(U.crm, 'n3'), newContact('n3', REP2))); // owned by someone else
    await assertFails(setDoc(contact(U.crm, 'n4'), newContact('n4', U.crm, [REP2]))); // owner not in visibleTo
    const { visibleTo: _omit, ...noVisibility } = newContact('n5', U.crm);
    await assertFails(setDoc(contact(U.crm, 'n5'), noVisibility));
    await assertFails(setDoc(contact(U.crm, 'n6'), newContact('other-id', U.crm)));
    await assertSucceeds(setDoc(contact(ADMIN, 'n7'), newContact('n7', REP2)));
  });

  it('people it’s shared with can edit details but not sharing', async () => {
    await assertSucceeds(updateDoc(contact(U.crm, 'z'), { name: 'Z2' }));
    await assertFails(updateDoc(contact(U.crm, 'z'), { visibleTo: ['u_crm_rep2', U.crm, MGR] }));
    await assertFails(updateDoc(contact(U.crm, 'z'), { ownerId: U.crm }));
    await assertFails(deleteDoc(contact(U.crm, 'z')));
    await assertFails(updateDoc(contact(U.crm, 'y'), { name: 'Y2' }));
  });

  it('the owner (or an admin) shares, unshares, transfers and deletes', async () => {
    await assertSucceeds(updateDoc(contact(U.crm, 'x'), { visibleTo: [U.crm, REP2] }));
    await assertSucceeds(updateDoc(contact(REP2, 'z'), { visibleTo: ['u_crm_rep2'] }));
    await assertFails(updateDoc(contact(U.crm, 'x'), { visibleTo: [REP2] })); // owner must stay
    await assertSucceeds(updateDoc(contact(U.crm, 'x'), { ownerId: REP2, visibleTo: [REP2, U.crm] }));
    await assertSucceeds(updateDoc(contact(ADMIN, 'y'), { visibleTo: ['u_crm_rep2', U.crm] }));
    await assertSucceeds(deleteDoc(contact(REP2, 'y')));
    await assertFails(updateDoc(contact(ADMIN, 'x'), { id: 'other' }));
  });
});

describe('invite-only invitations (ADR-020)', () => {
  const invite = (id: string, role: string, over: Record<string, unknown> = {}) => ({
    id,
    orgId: 'org_mustard',
    email: `${id}@x.com`,
    role,
    status: 'pending',
    ...over,
  });

  it('reps cannot invite anyone or create placeholders', async () => {
    await assertFails(setDoc(doc(fs(env, U.crm), `${ORG}/invites/i1`), invite('i1', 'rep')));
    await assertFails(setDoc(doc(fs(env, U.crm), 'invites_index/i1'), invite('i1', 'rep')));
    await assertFails(setDoc(doc(fs(env, U.crm), `${ORG}/users/p1`), { id: 'p1', email: 'p1@x.com', role: 'rep', status: 'invited' }));
  });

  it('managers invite reps and managers, not admins', async () => {
    await assertSucceeds(setDoc(doc(fs(env, MGR), `${ORG}/invites/i2`), invite('i2', 'rep')));
    await assertSucceeds(setDoc(doc(fs(env, MGR), `${ORG}/invites/i3`), invite('i3', 'manager')));
    await assertSucceeds(setDoc(doc(fs(env, MGR), 'invites_index/i3'), invite('i3', 'manager')));
    await assertFails(setDoc(doc(fs(env, MGR), `${ORG}/invites/i4`), invite('i4', 'admin')));
    await assertFails(updateDoc(doc(fs(env, MGR), `${ORG}/invites/inv_old`), { role: 'admin' }));
    await assertFails(updateDoc(doc(fs(env, MGR), `${ORG}/invites/inv_old`), { email: 'me@x.com' }));
    await assertSucceeds(updateDoc(doc(fs(env, MGR), `${ORG}/invites/inv_old`), { status: 'cancelled' }));
  });

  it('admins may invite admins; an invite’s id must match its document', async () => {
    await assertSucceeds(setDoc(doc(fs(env, ADMIN), `${ORG}/invites/i5`), invite('i5', 'admin')));
    await assertFails(setDoc(doc(fs(env, ADMIN), `${ORG}/invites/i6`), invite('other', 'rep')));
    await assertFails(setDoc(doc(fs(env, ADMIN), `${ORG}/invites/i7`), invite('i7', 'rep', { orgId: 'org_other' })));
  });
});

describe('sequences', () => {
  const seq = (uid: string, id: string, senders: string[]) =>
    setDoc(doc(fs(env, uid), `${ORG}/sequences/${id}`), { id, orgId: 'org_mustard', createdBy: uid, steps: [], settings: { senderUserIds: senders } });

  it('a sequence can only send from its creator’s own mailbox', async () => {
    await assertSucceeds(seq(U.crm, 's2', [U.crm]));
    await assertFails(seq(U.crm, 's3', [REP2]));
  });

  it('only the creator or a manager edits steps; anyone may pause', async () => {
    await assertFails(updateDoc(doc(fs(env, REP2), `${ORG}/sequences/s1`), { steps: [{ subject: 'x' }] }));
    await assertFails(updateDoc(doc(fs(env, REP2), `${ORG}/sequences/s1`), { 'settings.senderUserIds': [REP2] }));
    await assertSucceeds(updateDoc(doc(fs(env, REP2), `${ORG}/sequences/s1`), { status: 'paused' }));
    await assertSucceeds(updateDoc(doc(fs(env, MGR), `${ORG}/sequences/s1`), { steps: [{ subject: 'y' }] }));
    await assertSucceeds(updateDoc(doc(fs(env, U.crm), `${ORG}/sequences/s1`), { steps: [] }));
    // Regression: the enrollments rule used to match the sequence document itself.
    await assertFails(updateDoc(doc(fs(env, MGR), `${ORG}/sequences/s1`), { 'settings.senderUserIds': [REP2] }));
    await assertFails(updateDoc(doc(fs(env, U.crm), `${ORG}/sequences/s1`), { createdBy: REP2 }));
  });

  it('only the creator or a manager enrolls contacts', async () => {
    await assertFails(setDoc(doc(fs(env, REP2), `${ORG}/sequences/s1/enrollments/x`), { contactId: 'x' }));
    await assertSucceeds(setDoc(doc(fs(env, U.crm), `${ORG}/sequences/s1/enrollments/x`), { contactId: 'x' }));
    await assertSucceeds(setDoc(doc(fs(env, MGR), `${ORG}/sequences/s1/enrollments/z`), { contactId: 'z' }));
  });
});

describe('other CRM collections', () => {
  it('email events are admin-only; import jobs must be your own', async () => {
    await assertFails(getDocs(collection(fs(env, U.crm), `${ORG}/emailEvents`)));
    await assertSucceeds(getDocs(collection(fs(env, ADMIN), `${ORG}/emailEvents`)));
    await assertSucceeds(setDoc(doc(fs(env, U.crm), `${ORG}/importJobs/j1`), { id: 'j1', ownerId: U.crm }));
    await assertFails(setDoc(doc(fs(env, U.crm), `${ORG}/importJobs/j2`), { id: 'j2', ownerId: REP2 }));
  });
});
