import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { U, W, W2, fs, makeEnv, seed } from './helpers';

/** Phase 2 collections: teamspace visibility, versions, comments, presence, stats, audit, mail. */

let env: RulesTestEnvironment;
const NOW = '2026-12-01T00:00:00.000Z';

const EXTRA: Record<string, Record<string, unknown>> = {
  // Teamspaces with explicit visibility (the store's queries depend on it).
  'ws_teamspaces/open1': { id: 'open1', workspaceId: W, name: 'Open', visibility: 'open', memberIds: [U.alice] },
  'ws_teamspaces/closed1': { id: 'closed1', workspaceId: W, name: 'Closed', visibility: 'closed', memberIds: [U.alice] },
  'ws_teamspaces/secret': { id: 'secret', workspaceId: W, name: 'Secret', visibility: 'private', memberIds: [U.tina] },

  // Records attached to the shared page `pub` and to Alice's private page.
  'ws_versions/v1': { id: 'v1', workspaceId: W, pageId: 'pub', storagePath: 'versions/pub/a.bin', createdAt: NOW, createdBy: U.owner, label: null, sizeBytes: 10 },
  'ws_versions/v2': { id: 'v2', workspaceId: W, pageId: 'private', storagePath: 'versions/private/a.bin', createdAt: NOW, createdBy: U.alice, label: null, sizeBytes: 10 },
  'ws_comment_threads/t1': { id: 't1', workspaceId: W, pageId: 'pub', kind: 'page', resolved: false, commentCount: 1, participantIds: [U.owner], createdAt: NOW, createdBy: U.owner, updatedAt: NOW, deletedAt: null },
  'ws_comment_threads/t2': { id: 't2', workspaceId: W, pageId: 'private', kind: 'inline', resolved: false, commentCount: 1, participantIds: [U.alice], createdAt: NOW, createdBy: U.alice, updatedAt: NOW, deletedAt: null },
  'ws_comments/c1': { id: 'c1', workspaceId: W, pageId: 'pub', threadId: 't1', authorId: U.owner, body: [], text: 'hi', mentions: [], reactions: {}, createdAt: NOW, updatedAt: NOW, deletedAt: null },
  'ws_comments/c2': { id: 'c2', workspaceId: W, pageId: 'private', threadId: 't2', authorId: U.alice, body: [], text: 'secret', mentions: [], reactions: {}, createdAt: NOW, updatedAt: NOW, deletedAt: null },
  'ws_activity/a1': { id: 'a1', workspaceId: W, pageId: 'pub', actorId: U.owner, kind: 'edited', diff: null, at: NOW },
  'ws_page_stats/pub': { pageId: 'pub', workspaceId: W, views: 3, uniqueViewers: 2, lastViewedAt: NOW },
  'ws_page_stats/private': { pageId: 'private', workspaceId: W, views: 1, uniqueViewers: 1, lastViewedAt: NOW },
  [`ws_presence/${W}_${U.bob}`]: { workspaceId: W, uid: U.bob, pageId: 'pub', editing: false, at: NOW },
  'ws_audit/e1': { id: 'e1', workspaceId: W, actorId: U.owner, action: 'page.shared', targetId: 'pub', at: NOW },
  'ws_page_viewers/pub_u_owner': { pageId: 'pub', uid: U.owner, at: NOW },
  'ws_mail/m1': { to: 'someone@example.com', message: { subject: 's', text: 't' } },
  'ws_notifications/n1': { id: 'n1', workspaceId: W, recipientId: U.alice, type: 'mention', pageId: 'pub', actorId: U.owner, payload: {}, readAt: null, archivedAt: null, emailedAt: null, createdAt: NOW },
};

beforeAll(async () => {
  env = await makeEnv();
});
afterAll(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await seed(env, EXTRA);
});

// ---------------------------------------------------------------------------
describe('ws_teamspaces visibility', () => {
  const ts = (uid: string) => collection(fs(env, uid), 'ws_teamspaces');

  it('members see open and closed teamspaces with the visibility query', async () => {
    const snap = await assertSucceeds(getDocs(query(ts(U.bob), where('workspaceId', '==', W), where('visibility', 'in', ['open', 'closed']))));
    const ids = snap.docs.map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining(['closed1', 'open1']));
    expect(ids).not.toContain('secret');
  });
  it('members list the teamspaces they belong to, private included', async () => {
    const snap = await assertSucceeds(getDocs(query(ts(U.tina), where('workspaceId', '==', W), where('memberIds', 'array-contains', U.tina))));
    expect(snap.docs.map((d) => d.id)).toContain('secret');
  });
  it('a private teamspace is hidden from non-members', async () => {
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_teamspaces', 'secret')));
    await assertFails(getDocs(query(ts(U.bob), where('workspaceId', '==', W))));
  });
  it('admins can list every teamspace', async () => {
    const snap = await assertSucceeds(getDocs(query(ts(U.admin), where('workspaceId', '==', W))));
    expect(snap.docs.map((d) => d.id)).toContain('secret');
  });
  it('other workspaces and outsiders see nothing', async () => {
    await assertFails(getDoc(doc(fs(env, U.eve), 'ws_teamspaces', 'open1')));
    await assertFails(getDoc(doc(fs(env, U.crm), 'ws_teamspaces', 'open1')));
  });
  it('clients never write teamspaces', async () => {
    await assertFails(updateDoc(doc(fs(env, U.admin), 'ws_teamspaces', 'open1'), { name: 'x' }));
  });
});

// ---------------------------------------------------------------------------
describe.each([
  ['ws_versions', 'v1', 'v2'],
  ['ws_comment_threads', 't1', 't2'],
  ['ws_comments', 'c1', 'c2'],
])('%s (readable with the page, server-written)', (col, shared, priv) => {
  it('page readers list by pageId', async () => {
    const snap = await assertSucceeds(getDocs(query(collection(fs(env, U.bob), col), where('pageId', '==', 'pub'))));
    expect(snap.size).toBe(1);
  });
  it('people who cannot read the page are denied', async () => {
    await assertFails(getDoc(doc(fs(env, U.bob), col, priv)));
    await assertFails(getDocs(query(collection(fs(env, U.bob), col), where('pageId', '==', 'private'))));
    await assertFails(getDoc(doc(fs(env, U.eve), col, shared)));
    await assertFails(getDoc(doc(fs(env, null), col, shared)));
  });
  it('the private page owner can read', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), col, priv)));
  });
  it('an unfiltered list is denied', async () => {
    await assertFails(getDocs(collection(fs(env, U.owner), col)));
  });
  it('clients never write', async () => {
    await assertFails(setDoc(doc(fs(env, U.owner), col, 'new'), { workspaceId: W, pageId: 'pub' }));
    await assertFails(updateDoc(doc(fs(env, U.owner), col, shared), { workspaceId: W }));
    await assertFails(deleteDoc(doc(fs(env, U.owner), col, shared)));
  });
});

describe('ws_versions / ws_activity ordered queries', () => {
  it('version history query (pageId, createdAt desc) is allowed', async () => {
    await assertSucceeds(getDocs(query(collection(fs(env, U.bob), 'ws_versions'), where('pageId', '==', 'pub'), orderBy('createdAt', 'desc'), limit(200))));
  });
  it('updates feed query (pageId, at desc) is allowed', async () => {
    await assertSucceeds(getDocs(query(collection(fs(env, U.bob), 'ws_activity'), where('pageId', '==', 'pub'), orderBy('at', 'desc'), limit(60))));
  });
});

// ---------------------------------------------------------------------------
describe('ws_page_stats', () => {
  it('page readers get the stats doc', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.bob), 'ws_page_stats', 'pub')));
  });
  it('non-readers, listing and writes are denied', async () => {
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_page_stats', 'private')));
    await assertFails(getDocs(collection(fs(env, U.owner), 'ws_page_stats')));
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_page_stats', 'pub'), { views: 1000 }));
  });
});

// ---------------------------------------------------------------------------
describe('ws_presence', () => {
  const mine = (uid: string, data: Record<string, unknown>, ws = W) => setDoc(doc(fs(env, uid), 'ws_presence', `${ws}_${uid}`), data);
  const ok = (uid: string, ws = W) => ({ workspaceId: ws, uid, pageId: 'pub', editing: true, at: NOW });

  it('members write their own heartbeat', async () => {
    await assertSucceeds(mine(U.alice, ok(U.alice)));
    await assertSucceeds(mine(U.alice, { ...ok(U.alice), pageId: null, editing: false }));
    await assertSucceeds(deleteDoc(doc(fs(env, U.bob), 'ws_presence', `${W}_${U.bob}`)));
  });
  it('nobody writes someone else’s heartbeat', async () => {
    await assertFails(setDoc(doc(fs(env, U.alice), 'ws_presence', `${W}_${U.bob}`), ok(U.bob)));
    await assertFails(mine(U.alice, { ...ok(U.alice), uid: U.bob }));
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_presence', `${W}_${U.bob}`)));
  });
  it('extra or mistyped fields are rejected', async () => {
    await assertFails(mine(U.alice, { ...ok(U.alice), email: 'x' }));
    await assertFails(mine(U.alice, { ...ok(U.alice), editing: 'yes' }));
    await assertFails(mine(U.alice, { ...ok(U.alice), pageId: 42 }));
  });
  it('suspended members and outsiders cannot write or read', async () => {
    await assertFails(mine(U.sam, ok(U.sam)));
    await assertFails(mine(U.crm, ok(U.crm)));
    await assertFails(mine(U.eve, ok(U.eve)));
    await assertFails(getDocs(query(collection(fs(env, U.sam), 'ws_presence'), where('workspaceId', '==', W))));
    await assertFails(getDocs(query(collection(fs(env, U.eve), 'ws_presence'), where('workspaceId', '==', W))));
  });
  it('members (guests included) list presence for their workspace', async () => {
    for (const uid of [U.alice, U.gus]) {
      const snap = await assertSucceeds(getDocs(query(collection(fs(env, uid), 'ws_presence'), where('workspaceId', '==', W))));
      expect(snap.size).toBe(1);
    }
  });
  it('a w2 owner cannot write a w1 heartbeat', async () => {
    await assertFails(mine(U.eve, ok(U.eve, W), W));
    await assertSucceeds(mine(U.eve, ok(U.eve, W2), W2));
  });
});

// ---------------------------------------------------------------------------
describe('ws_audit', () => {
  const list = (uid: string) => getDocs(query(collection(fs(env, uid), 'ws_audit'), where('workspaceId', '==', W), orderBy('at', 'desc')));
  it('owners and admins read the audit log', async () => {
    await assertSucceeds(list(U.owner));
    await assertSucceeds(list(U.admin));
  });
  it('members, guests and outsiders cannot', async () => {
    for (const uid of [U.alice, U.gus, U.sam, U.eve, U.crm]) await assertFails(list(uid));
  });
  it('nobody writes it', async () => {
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_audit', 'x'), { workspaceId: W, actorId: U.owner, action: 'page.shared', at: NOW }));
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_audit', 'e1')));
  });
});

// ---------------------------------------------------------------------------
describe('server-only collections', () => {
  it.each(['ws_page_viewers/pub_u_owner', 'ws_mail/m1'])('%s is closed to clients', async (path) => {
    const [col, id] = path.split('/');
    await assertFails(getDoc(doc(fs(env, U.owner), col, id)));
    await assertFails(setDoc(doc(fs(env, U.owner), col, 'x'), { a: 1 }));
  });
});

// ---------------------------------------------------------------------------
describe('ws_notifications (Phase 2 inbox)', () => {
  const n = (uid: string) => doc(fs(env, uid), 'ws_notifications', 'n1');
  it('the recipient marks read / archives', async () => {
    await assertSucceeds(updateDoc(n(U.alice), { readAt: NOW }));
    await assertSucceeds(updateDoc(n(U.alice), { archivedAt: NOW, readAt: NOW }));
    await assertSucceeds(updateDoc(n(U.alice), { readAt: null, archivedAt: null }));
  });
  it('the recipient cannot change anything else (emailedAt, payload, recipient)', async () => {
    await assertFails(updateDoc(n(U.alice), { emailedAt: NOW }));
    await assertFails(updateDoc(n(U.alice), { payload: { text: 'x' } }));
    await assertFails(updateDoc(n(U.alice), { recipientId: U.bob }));
  });
  it('the inbox query works; other people cannot read it', async () => {
    await assertSucceeds(
      getDocs(query(collection(fs(env, U.alice), 'ws_notifications'), where('recipientId', '==', U.alice), where('workspaceId', '==', W), orderBy('createdAt', 'desc'), limit(100)))
    );
    await assertFails(getDoc(n(U.bob)));
    await assertFails(updateDoc(n(U.bob), { readAt: NOW }));
  });
});
