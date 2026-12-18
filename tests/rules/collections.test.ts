import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { U, W, W2, adminWrite, fs, makeEnv, seed, view } from './helpers';

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await makeEnv();
});
afterAll(async () => {
  await env?.cleanup();
});
beforeEach(async () => {
  await seed(env);
});

const ALL_OUTSIDERS = [U.sam, U.ivy, U.crm, U.eve, null] as const;

// ---------------------------------------------------------------------------
describe('ws_workspaces', () => {
  const get = (uid: string | null, id = W) => getDoc(doc(fs(env, uid), 'ws_workspaces', id));

  it('active members (any role, guests included) can get', async () => {
    for (const uid of [U.owner, U.admin, U.alice, U.gus, U.tina]) await assertSucceeds(get(uid));
  });
  it('suspended / invited / non-members / unauthenticated cannot', async () => {
    for (const uid of ALL_OUTSIDERS) await assertFails(get(uid));
    await assertFails(get(U.alice, W2));
  });
  it('list is denied', async () => {
    await assertFails(getDocs(collection(fs(env, U.owner), 'ws_workspaces')));
  });
  it('never writable', async () => {
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_workspaces', W), { name: 'x' }));
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_workspaces', 'w9'), { id: 'w9', name: 'x' }));
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_workspaces', W)));
  });
});

// ---------------------------------------------------------------------------
describe('ws_members', () => {
  const list = (uid: string | null, ws = W) =>
    getDocs(query(collection(fs(env, uid), 'ws_members'), where('workspaceId', '==', ws)));

  it('active members list the workspace members', async () => {
    for (const uid of [U.owner, U.admin, U.alice, U.gus]) {
      const snap = await assertSucceeds(list(uid));
      expect(snap.size).toBe(8);
    }
  });
  it('active member can get own and others member docs', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_members', `${W}_${U.alice}`)));
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_members', `${W}_${U.bob}`)));
  });
  it('suspended / invited / outsiders / other workspace cannot list or get', async () => {
    for (const uid of ALL_OUTSIDERS) await assertFails(list(uid));
    await assertFails(list(U.alice, W2));
    await assertFails(getDoc(doc(fs(env, U.sam), 'ws_members', `${W}_${U.sam}`)));
    await assertFails(getDoc(doc(fs(env, U.eve), 'ws_members', `${W}_${U.alice}`)));
  });
  it('list without workspaceId filter is denied', async () => {
    await assertFails(getDocs(collection(fs(env, U.owner), 'ws_members')));
  });
  it('never writable (no self-promotion, no self-join, no self-reactivation)', async () => {
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_members', `${W}_${U.alice}`), { role: 'owner' }));
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_members', `${W}_${U.alice}`), { role: 'admin' }));
    await assertFails(updateDoc(doc(fs(env, U.sam), 'ws_members', `${W}_${U.sam}`), { status: 'active' }));
    await assertFails(
      setDoc(doc(fs(env, U.crm), 'ws_members', `${W}_${U.crm}`), {
        workspaceId: W,
        uid: U.crm,
        role: 'member',
        status: 'active',
      })
    );
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_members', `${W}_${U.bob}`)));
  });
});

// ---------------------------------------------------------------------------
describe('ws_teamspaces', () => {
  // Members list with the visibility filter (private teamspaces are hidden; see phase2.test.ts).
  const list = (uid: string | null, ws = W) =>
    getDocs(query(collection(fs(env, uid), 'ws_teamspaces'), where('workspaceId', '==', ws), where('visibility', 'in', ['open', 'closed'])));

  it('active members can list and get', async () => {
    for (const uid of [U.owner, U.admin, U.alice, U.gus]) await assertSucceeds(list(uid));
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_teamspaces', 't1')));
  });
  it('outsiders cannot', async () => {
    for (const uid of ALL_OUTSIDERS) await assertFails(list(uid));
    await assertFails(list(U.alice, W2));
    await assertFails(getDoc(doc(fs(env, U.alice), 'ws_teamspaces', 't2')));
  });
  it('never writable', async () => {
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_teamspaces', 't1'), { name: 'x' }));
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_teamspaces', 't9'), { workspaceId: W, name: 'x' }));
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_teamspaces', 't1')));
  });
});

// ---------------------------------------------------------------------------
describe('ws_databases', () => {
  const get = (uid: string | null, id: string) => getDoc(doc(fs(env, uid), 'ws_databases', id));
  const upd = (uid: string | null, id: string, data: Record<string, unknown>) =>
    updateDoc(doc(fs(env, uid), 'ws_databases', id), data);

  it('get follows the container page', async () => {
    for (const uid of [U.owner, U.admin, U.alice, U.bob]) await assertSucceeds(get(uid, 'db1'));
    await assertSucceeds(get(U.bob, 'db3')); // viewer of container
    await assertSucceeds(get(U.alice, 'db2'));
    for (const uid of [U.owner, U.bob, U.gus]) await assertFails(get(uid, 'db2'));
    await assertFails(get(U.gus, 'db1'));
    for (const uid of ALL_OUTSIDERS) await assertFails(get(uid, 'db1'));
  });

  it('revoking container access revokes the database', async () => {
    await assertSucceeds(get(U.bob, 'db1'));
    await adminWrite(env, 'ws_pages/dbc', { aclReaders: [U.owner], aclWriters: [U.owner] });
    await assertFails(get(U.bob, 'db1'));
  });

  it('list is denied', async () => {
    await assertFails(getDocs(collection(fs(env, U.owner), 'ws_databases')));
    await assertFails(
      getDocs(query(collection(fs(env, U.owner), 'ws_databases'), where('containerPageId', '==', 'dbc')))
    );
  });

  it('editors of the container update allowed keys', async () => {
    await assertSucceeds(
      upd(U.bob, 'db1', {
        title: 'Renamed',
        description: 'desc',
        'properties.priority': { id: 'priority', name: 'Priority', type: 'select', options: [] },
        propertyOrder: ['title', 'status', 'priority'],
        defaultTemplateId: 'tpl1',
        updatedAt: 'now',
        updatedBy: U.bob,
      })
    );
    await assertSucceeds(upd(U.bob, 'db1', { 'properties.title.name': 'Task', updatedAt: 'now', updatedBy: U.bob }));
  });

  it('viewers / no access cannot update', async () => {
    await assertFails(upd(U.bob, 'db3', { title: 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.bob, 'db2', { title: 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.gus, 'db1', { title: 'x', updatedAt: 'now', updatedBy: U.gus }));
    for (const uid of [U.sam, U.ivy, U.crm, U.eve]) await assertFails(upd(uid, 'db1', { title: 'x' }));
  });

  it('server-only keys are denied', async () => {
    for (const [k, v] of Object.entries({
      containerPageId: 'private',
      titlePropertyId: 'status',
      rowCount: 99,
      rowCounter: 99,
      workspaceId: W2,
      inline: true,
      createdBy: U.bob,
    })) {
      await assertFails(upd(U.bob, 'db1', { [k]: v, updatedAt: 'now', updatedBy: U.bob }));
    }
  });

  it('title property type cannot change away from "title"', async () => {
    await assertFails(upd(U.bob, 'db1', { 'properties.title.type': 'text', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(
      upd(U.bob, 'db1', {
        properties: { status: { id: 'status', name: 'Status', type: 'select' } },
        updatedAt: 'now',
        updatedBy: U.bob,
      })
    );
  });

  it('type checks and updatedBy spoofing', async () => {
    await assertFails(upd(U.bob, 'db1', { propertyOrder: 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.bob, 'db1', { properties: [], updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.bob, 'db1', { title: 'x', updatedAt: 'now', updatedBy: U.alice }));
  });

  it('create / delete denied', async () => {
    await assertFails(
      setDoc(doc(fs(env, U.owner), 'ws_databases', 'db9'), {
        id: 'db9',
        containerPageId: 'pub',
        workspaceId: W,
        properties: {},
        propertyOrder: [],
        titlePropertyId: 'title',
      })
    );
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_databases', 'db1')));
  });
});

// ---------------------------------------------------------------------------
describe('ws_views', () => {
  const list = (uid: string | null, containerPageId: string, databaseId: string) =>
    getDocs(
      query(
        collection(fs(env, uid), 'ws_views'),
        where('containerPageId', '==', containerPageId),
        where('databaseId', '==', databaseId)
      )
    );
  const create = (uid: string, id: string, databaseId: string, containerPageId: string, over = {}) =>
    setDoc(
      doc(fs(env, uid), 'ws_views', id),
      view(id, databaseId, containerPageId, { createdBy: uid, updatedBy: uid, ...over })
    );

  it('list with containerPageId + databaseId for readers of the container', async () => {
    const snap = await assertSucceeds(list(U.bob, 'dbc', 'db1'));
    expect(snap.docs.map((d) => d.id)).toEqual(['v1']);
    await assertSucceeds(list(U.bob, 'dbcview', 'db3'));
    await assertSucceeds(list(U.alice, 'dbcpriv', 'db2'));
    await assertSucceeds(list(U.owner, 'dbc', 'db1'));
  });

  it('list denied for non-readers, outsiders, or without containerPageId', async () => {
    await assertFails(list(U.bob, 'dbcpriv', 'db2'));
    await assertFails(list(U.gus, 'dbc', 'db1'));
    for (const uid of ALL_OUTSIDERS) await assertFails(list(uid, 'dbc', 'db1'));
    await assertFails(getDocs(query(collection(fs(env, U.bob), 'ws_views'), where('databaseId', '==', 'db1'))));
    // Mismatched pair: container the user can read, database whose views live elsewhere -> empty but allowed.
    const snap = await assertSucceeds(list(U.bob, 'dbc', 'db2'));
    expect(snap.size).toBe(0);
  });

  it('get follows the container page', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.bob), 'ws_views', 'v1')));
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_views', 'v2')));
    await assertFails(getDoc(doc(fs(env, U.sam), 'ws_views', 'v1')));
  });

  it('editors of the container create / update / delete', async () => {
    await assertSucceeds(create(U.bob, 'vnew', 'db1', 'dbc', { type: 'board' }));
    await assertSucceeds(
      updateDoc(doc(fs(env, U.bob), 'ws_views', 'v1'), {
        name: 'Board',
        type: 'board',
        sorts: [{ propertyId: 'status', direction: 'asc' }],
        updatedAt: 'now',
        updatedBy: U.bob,
      })
    );
    await assertSucceeds(deleteDoc(doc(fs(env, U.bob), 'ws_views', 'vnew')));
    await assertSucceeds(create(U.alice, 'vpriv', 'db2', 'dbcpriv'));
  });

  it('viewers of the container are read-only', async () => {
    await assertFails(create(U.bob, 'vx', 'db3', 'dbcview'));
    await assertFails(updateDoc(doc(fs(env, U.bob), 'ws_views', 'v3'), { name: 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(deleteDoc(doc(fs(env, U.bob), 'ws_views', 'v3')));
    // Owner (editor) can.
    await assertSucceeds(updateDoc(doc(fs(env, U.owner), 'ws_views', 'v3'), { name: 'x', updatedAt: 'now', updatedBy: U.owner }));
  });

  it('non-readers / outsiders cannot write', async () => {
    await assertFails(create(U.bob, 'vx', 'db2', 'dbcpriv'));
    await assertFails(deleteDoc(doc(fs(env, U.bob), 'ws_views', 'v2')));
    for (const uid of [U.sam, U.ivy, U.crm, U.eve, U.gus]) {
      await assertFails(create(uid, 'vx', 'db1', 'dbc'));
      await assertFails(deleteDoc(doc(fs(env, uid), 'ws_views', 'v1')));
    }
  });

  it("create with a containerPageId that doesn't match the database's is denied", async () => {
    // bob can edit `pub`, but db2 lives in alice's private page.
    await assertFails(create(U.bob, 'vx', 'db2', 'pub'));
    await assertFails(create(U.bob, 'vx', 'db2', 'dbc'));
    // Unknown database.
    await assertFails(create(U.bob, 'vx', 'nope', 'dbc'));
  });

  it('create validation: id, workspaceId, createdBy, type', async () => {
    await assertFails(create(U.bob, 'vx', 'db1', 'dbc', { id: 'other' }));
    await assertFails(create(U.bob, 'vx', 'db1', 'dbc', { workspaceId: W2 }));
    await assertFails(create(U.bob, 'vx', 'db1', 'dbc', { createdBy: U.alice }));
    await assertFails(create(U.bob, 'vx', 'db1', 'dbc', { type: 'script' }));
  });

  it('update cannot change databaseId / containerPageId / workspaceId / id / createdBy, or spoof updatedBy', async () => {
    const v1 = doc(fs(env, U.bob), 'ws_views', 'v1');
    await assertFails(updateDoc(v1, { databaseId: 'db2', updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { containerPageId: 'dbcpriv', updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { workspaceId: W2, updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { id: 'zz', updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { createdBy: U.bob, updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { type: 'nope', updatedBy: U.bob }));
    await assertFails(updateDoc(v1, { name: 'x', updatedBy: U.alice }));
  });
});

// ---------------------------------------------------------------------------
for (const coll of ['ws_favorites', 'ws_recents'] as const) {
  describe(coll, () => {
    const mine = (uid: string | null) => {
      const c = query(collection(fs(env, uid), coll), where('uid', '==', uid ?? 'x'), where('workspaceId', '==', W));
      return getDocs(coll === 'ws_recents' ? query(c, orderBy('updatedAt', 'desc')) : c);
    };
    const put = (uid: string, id: string, over: Record<string, unknown> = {}) =>
      setDoc(doc(fs(env, uid), coll, id), {
        id,
        uid,
        workspaceId: W,
        pageId: 'pub',
        sortKey: 'a1',
        createdAt: 'now',
        updatedAt: 'now',
        ...over,
      });

    it('own list query succeeds and returns only own refs', async () => {
      const snap = await assertSucceeds(mine(U.alice));
      expect(snap.docs.every((d) => d.data().uid === U.alice)).toBe(true);
      expect(snap.size).toBeGreaterThan(0);
      if (coll === 'ws_recents') expect(snap.docs[0].id).toBe(`${U.alice}_dbc`);
    });

    it("someone else's refs: list and get denied", async () => {
      await assertFails(
        getDocs(query(collection(fs(env, U.alice), coll), where('uid', '==', U.bob), where('workspaceId', '==', W)))
      );
      await assertFails(getDocs(query(collection(fs(env, U.alice), coll), where('workspaceId', '==', W))));
      await assertFails(getDoc(doc(fs(env, U.alice), coll, `${U.bob}_pub`)));
      await assertSucceeds(getDoc(doc(fs(env, U.alice), coll, `${U.alice}_pub`)));
    });

    it('create/update/delete own with id {uid}_{pageId}', async () => {
      await assertSucceeds(put(U.alice, `${U.alice}_viewonly`, { pageId: 'viewonly' }));
      await assertSucceeds(put(U.alice, `${U.alice}_pub`, { sortKey: 'b' })); // overwrite = update
      await assertSucceeds(deleteDoc(doc(fs(env, U.alice), coll, `${U.alice}_pub`)));
      await assertSucceeds(put(U.gus, `${U.gus}_guestview`, { pageId: 'guestview' }));
    });

    it('wrong id, other uid, or foreign workspace are denied', async () => {
      await assertFails(put(U.alice, `${U.alice}_other`, { pageId: 'pub' }));
      await assertFails(put(U.alice, 'random', { pageId: 'pub' }));
      await assertFails(put(U.alice, `${U.bob}_viewonly`, { uid: U.bob, pageId: 'viewonly' }));
      await assertFails(put(U.alice, `${U.alice}_viewonly`, { uid: U.bob, pageId: 'viewonly' }));
      await assertFails(put(U.alice, `${U.alice}_w2page`, { pageId: 'w2page', workspaceId: W2 }));
      await assertFails(deleteDoc(doc(fs(env, U.alice), coll, `${U.bob}_pub`)));
    });

    it('suspended / non-members / unauthenticated denied', async () => {
      await assertFails(mine(U.sam));
      await assertFails(getDoc(doc(fs(env, U.sam), coll, `${U.sam}_pub`)));
      await assertFails(put(U.sam, `${U.sam}_viewonly`, { pageId: 'viewonly' }));
      await assertFails(put(U.crm, `${U.crm}_pub`));
      await assertFails(put(U.ivy, `${U.ivy}_pub`));
      await assertFails(mine(null));
    });
  });
}

// ---------------------------------------------------------------------------
describe('ws_notifications', () => {
  const mine = (uid: string | null) =>
    getDocs(
      query(collection(fs(env, uid), 'ws_notifications'), where('recipientId', '==', uid ?? 'x'), where('workspaceId', '==', W))
    );

  it('recipient can list/get own', async () => {
    const snap = await assertSucceeds(mine(U.alice));
    expect(snap.docs.map((d) => d.id)).toEqual(['n_alice']);
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_notifications', 'n_alice')));
  });

  it("others' notifications are denied", async () => {
    await assertFails(getDoc(doc(fs(env, U.alice), 'ws_notifications', 'n_bob')));
    await assertFails(
      getDocs(query(collection(fs(env, U.alice), 'ws_notifications'), where('recipientId', '==', U.bob), where('workspaceId', '==', W)))
    );
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_notifications'), where('workspaceId', '==', W))));
  });

  it('update only readAt / archivedAt on own', async () => {
    const n = doc(fs(env, U.alice), 'ws_notifications', 'n_alice');
    await assertSucceeds(updateDoc(n, { readAt: 'now' }));
    await assertSucceeds(updateDoc(n, { archivedAt: 'now' }));
    await assertFails(updateDoc(n, { payload: { snippet: 'x' } }));
    await assertFails(updateDoc(n, { recipientId: U.bob }));
    await assertFails(updateDoc(n, { readAt: 'now', type: 'share' }));
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_notifications', 'n_bob'), { readAt: 'now' }));
  });

  it('create / delete denied', async () => {
    await assertFails(
      setDoc(doc(fs(env, U.alice), 'ws_notifications', 'nx'), { recipientId: U.alice, workspaceId: W, readAt: null })
    );
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_notifications', 'n_alice')));
  });

  it('suspended member is denied their notifications', async () => {
    await assertFails(getDoc(doc(fs(env, U.sam), 'ws_notifications', 'n_sam')));
    await assertFails(mine(U.sam));
    await assertFails(updateDoc(doc(fs(env, U.sam), 'ws_notifications', 'n_sam'), { readAt: 'now' }));
    await assertFails(mine(null));
  });
});

// ---------------------------------------------------------------------------
describe('ws_activity', () => {
  const byPage = (uid: string | null, pageId: string) =>
    getDocs(query(collection(fs(env, uid), 'ws_activity'), where('pageId', '==', pageId)));

  it('readers of the page can read its activity', async () => {
    await assertSucceeds(byPage(U.bob, 'pub'));
    await assertSucceeds(getDoc(doc(fs(env, U.bob), 'ws_activity', 'a_pub')));
    await assertSucceeds(byPage(U.alice, 'private'));
  });
  it('others cannot', async () => {
    await assertFails(byPage(U.bob, 'private'));
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_activity', 'a_private')));
    for (const uid of ALL_OUTSIDERS) await assertFails(byPage(uid, 'pub'));
    await assertFails(getDocs(collection(fs(env, U.owner), 'ws_activity')));
  });
  it('never writable', async () => {
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_activity', 'ax'), { pageId: 'pub', workspaceId: W }));
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_activity', 'a_pub')));
  });
});

// ---------------------------------------------------------------------------
describe('server-only collections', () => {
  for (const [coll, id] of [
    ['ws_secrets_oauth', 's1'],
    ['ws_automation_runs', 'r1'],
    ['ws_ai_usage', 'x1'],
    ['ws_reminders', 'anything'],
    ['ws_versions', 'anything'],
    ['ws_embeddings', 'anything'],
  ] as const) {
    it(`${coll} is denied for everyone`, async () => {
      for (const uid of [U.owner, U.admin, U.alice]) {
        await assertFails(getDoc(doc(fs(env, uid), coll, id)));
        await assertFails(getDocs(query(collection(fs(env, uid), coll), where('workspaceId', '==', W))));
        await assertFails(setDoc(doc(fs(env, uid), coll, 'new'), { workspaceId: W, uid }));
      }
      await assertFails(getDoc(doc(fs(env, null), coll, id)));
    });
  }
});
