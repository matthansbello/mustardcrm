import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { M, TS, U, W, W2, adminWrite, fs, makeEnv, page, seed } from './helpers';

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

const getPage = (uid: string | null, id: string) => getDoc(doc(fs(env, uid), 'ws_pages', id));

/** Sidebar query: top-level/non-row pages readable through `token`. */
const sidebar = (uid: string | null, token: string, ws = W) =>
  getDocs(
    query(
      collection(fs(env, uid), 'ws_pages'),
      where('workspaceId', '==', ws),
      where('databaseId', '==', null),
      where('aclReaders', 'array-contains', token)
    )
  );

/** Database rows query. */
const rows = (uid: string | null, token: string, databaseId = 'db1') =>
  getDocs(
    query(
      collection(fs(env, uid), 'ws_pages'),
      where('workspaceId', '==', W),
      where('databaseId', '==', databaseId),
      where('deletedAt', '==', null),
      where('aclReaders', 'array-contains', token)
    )
  );

describe('ws_pages get', () => {
  it('members read pages shared with the member token', async () => {
    for (const uid of [U.owner, U.admin, U.alice, U.bob, U.tina]) await assertSucceeds(getPage(uid, 'pub'));
  });

  it('guests do not get the member token', async () => {
    await assertFails(getPage(U.gus, 'pub'));
    await assertSucceeds(getPage(U.gus, 'guestview'));
    await assertSucceeds(getPage(U.gus, 'guestedit'));
    await assertFails(getPage(U.alice, 'guestedit'));
  });

  it('private page is visible to its owner only (admins and the workspace owner included)', async () => {
    await assertSucceeds(getPage(U.alice, 'private'));
    for (const uid of [U.owner, U.admin, U.bob, U.tina, U.gus]) await assertFails(getPage(uid, 'private'));
  });

  it('explicit uid share', async () => {
    await assertSucceeds(getPage(U.bob, 'bobview'));
    await assertFails(getPage(U.alice, 'bobview'));
  });

  it('teamspace token is matched through the member doc principals', async () => {
    await assertSucceeds(getPage(U.tina, 'tspage'));
    await assertFails(getPage(U.alice, 'tspage'));
  });

  it('suspended / invited / non-member / other-workspace / unauthenticated are denied', async () => {
    for (const uid of [U.sam, U.ivy, U.crm, U.eve, null]) await assertFails(getPage(uid, 'pub'));
    await assertFails(getPage(U.alice, 'w2page'));
    await assertSucceeds(getPage(U.eve, 'w2page'));
  });

  it('trashed pages stay readable to readers (trash view)', async () => {
    await assertSucceeds(getPage(U.alice, 'trashed'));
    await assertFails(getPage(U.gus, 'trashed'));
  });

  it('revoked access: removing a user from aclReaders revokes get', async () => {
    await assertSucceeds(getPage(U.bob, 'bobview'));
    await adminWrite(env, 'ws_pages/bobview', { aclReaders: [U.owner], aclWriters: [U.owner] });
    await assertFails(getPage(U.bob, 'bobview'));
  });

  it('revoked access: suspending a member revokes everything', async () => {
    await assertSucceeds(getPage(U.bob, 'pub'));
    await adminWrite(env, `ws_members/${W}_${U.bob}`, { status: 'suspended' });
    await assertFails(getPage(U.bob, 'pub'));
    await assertFails(getPage(U.bob, 'bobview'));
  });

  it('moved page: ACL recomputed under a private parent is no longer readable by other members', async () => {
    await assertSucceeds(getPage(U.bob, 'pub'));
    // Server moves `pub` under alice's private page and recomputes its ACL from the parent.
    await adminWrite(env, 'ws_pages/pub', {
      parentType: 'page',
      parentId: 'private',
      ancestorIds: ['private'],
      acl: { owners: [U.alice], editors: [], commenters: [], viewers: [] },
      aclReaders: [U.alice],
      aclWriters: [U.alice],
    });
    await assertFails(getPage(U.bob, 'pub'));
    await assertFails(getPage(U.owner, 'pub'));
    await assertSucceeds(getPage(U.alice, 'pub'));
    // And it drops out of bob's sidebar query.
    const snap = await assertSucceeds(sidebar(U.bob, M));
    expect(snap.docs.map((d) => d.id)).not.toContain('pub');
  });
});

describe('ws_pages sidebar queries', () => {
  it('member: uid query and member-token query both succeed', async () => {
    const byUid = await assertSucceeds(sidebar(U.bob, U.bob));
    expect(byUid.docs.map((d) => d.id).sort()).toEqual(['bobview']);
    const byToken = await assertSucceeds(sidebar(U.bob, M));
    const ids = byToken.docs.map((d) => d.id);
    expect(ids).toContain('pub');
    expect(ids).not.toContain('private');
    expect(ids).not.toContain('row1'); // rows are excluded by databaseId == null
  });

  it('owner/admin: same two queries', async () => {
    await assertSucceeds(sidebar(U.owner, U.owner));
    await assertSucceeds(sidebar(U.owner, M));
    await assertSucceeds(sidebar(U.admin, U.admin));
    await assertSucceeds(sidebar(U.admin, M));
  });

  it('guest: uid query succeeds, member-token query fails', async () => {
    const snap = await assertSucceeds(sidebar(U.gus, U.gus));
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['guestedit', 'guestview']);
    await assertFails(sidebar(U.gus, M));
  });

  it("querying someone else's uid fails", async () => {
    await assertFails(sidebar(U.bob, U.alice));
    await assertFails(sidebar(U.owner, U.alice));
  });

  it('querying another workspace (or its member token) fails', async () => {
    await assertFails(sidebar(U.alice, `ws:${W2}:member`, W2));
    await assertFails(sidebar(U.alice, U.alice, W2));
    await assertFails(sidebar(U.alice, `ws:${W2}:member`, W)); // token for another ws in this ws
  });

  it('a query without the workspaceId equality fails', async () => {
    await assertFails(
      getDocs(query(collection(fs(env, U.alice), 'ws_pages'), where('aclReaders', 'array-contains', U.alice)))
    );
  });

  it('a query without an aclReaders constraint fails', async () => {
    await assertFails(
      getDocs(
        query(collection(fs(env, U.alice), 'ws_pages'), where('workspaceId', '==', W), where('databaseId', '==', null))
      )
    );
  });

  it('suspended / invited / non-member / unauthenticated: both queries fail', async () => {
    for (const uid of [U.sam, U.ivy, U.crm, U.eve]) {
      await assertFails(sidebar(uid, uid));
      await assertFails(sidebar(uid, M));
    }
    await assertFails(sidebar(null, M));
  });

  it('teamspace member: array-contains ts token query succeeds; others fail', async () => {
    const snap = await assertSucceeds(sidebar(U.tina, TS));
    expect(snap.docs.map((d) => d.id)).toEqual(['tspage']);
    await assertFails(sidebar(U.alice, TS));
    await assertFails(sidebar(U.gus, TS));
  });
});

describe('ws_pages database rows query', () => {
  it('member via member token and via uid', async () => {
    const snap = await assertSucceeds(rows(U.bob, M));
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['row1', 'row2']);
    await assertSucceeds(rows(U.alice, U.alice));
    const own = await assertSucceeds(rows(U.alice, U.alice));
    expect(own.docs.map((d) => d.id)).toEqual(['rowpriv']);
  });

  it('guest uid query succeeds (empty), member-token query fails', async () => {
    const snap = await assertSucceeds(rows(U.gus, U.gus));
    expect(snap.size).toBe(0);
    await assertFails(rows(U.gus, M));
  });

  it("other people's uid / outsiders fail", async () => {
    await assertFails(rows(U.bob, U.alice));
    for (const uid of [U.sam, U.ivy, U.crm, U.eve, null]) await assertFails(rows(uid, M));
  });
});

describe('ws_pages update', () => {
  const upd = (uid: string | null, id: string, data: Record<string, unknown>) =>
    updateDoc(doc(fs(env, uid), 'ws_pages', id), data);

  const stamp = (uid: string) => ({ updatedAt: 'now', updatedBy: uid, lastEditedAt: 'now', lastEditedBy: uid });

  it('editor via member token can change every client-editable field', async () => {
    await assertSucceeds(
      upd(U.bob, 'pub', {
        title: 'New title',
        icon: { type: 'emoji', value: '🌭' },
        cover: { type: 'gradient', value: 'g1' },
        properties: { status: 'open' },
        sortKey: 'a1',
        locked: false,
        ...stamp(U.bob),
      })
    );
  });

  it('owner/admin edit via token, explicit uid editor edits, guest editor edits', async () => {
    await assertSucceeds(upd(U.owner, 'pub', { title: 'x', ...stamp(U.owner) }));
    await assertSucceeds(upd(U.admin, 'pub', { title: 'y', ...stamp(U.admin) }));
    await assertSucceeds(upd(U.alice, 'private', { title: 'z', ...stamp(U.alice) }));
    await assertSucceeds(upd(U.gus, 'guestedit', { title: 'g', ...stamp(U.gus) }));
    await assertSucceeds(upd(U.tina, 'tspage', { title: 't', ...stamp(U.tina) }));
  });

  it('properties.<id> field paths', async () => {
    await assertSucceeds(upd(U.bob, 'row1', { 'properties.status': 'done', ...stamp(U.bob) }));
    await assertSucceeds(upd(U.bob, 'row1', { 'properties.status': deleteField(), ...stamp(U.bob) }));
  });

  it('viewers / commenters / guest viewers cannot edit', async () => {
    await assertFails(upd(U.bob, 'viewonly', { title: 'x', ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'bobview', { title: 'x', ...stamp(U.bob) }));
    await assertFails(upd(U.gus, 'guestview', { title: 'x', ...stamp(U.gus) }));
    await assertFails(upd(U.gus, 'pub', { title: 'x', ...stamp(U.gus) })); // guest has no member token
  });

  it('no access / suspended / outsiders / unauthenticated cannot edit', async () => {
    await assertFails(upd(U.bob, 'private', { title: 'x', ...stamp(U.bob) }));
    await assertFails(upd(U.owner, 'private', { title: 'x', ...stamp(U.owner) }));
    for (const uid of [U.sam, U.ivy, U.crm, U.eve]) await assertFails(upd(uid, 'pub', { title: 'x', ...stamp(uid) }));
    await assertFails(upd(null, 'pub', { title: 'x' }));
  });

  it('every edit must name its author (updatedBy = caller)', async () => {
    // 'pub' was last edited by the owner: an edit that leaves updatedBy alone would credit them.
    await assertFails(upd(U.alice, 'pub', { title: 'y', updatedAt: 'now' }));
    await assertFails(upd(U.alice, 'pub', { title: 'y', ...stamp(U.alice), updatedBy: U.bob }));
    await assertSucceeds(upd(U.alice, 'pub', { title: 'x', ...stamp(U.alice) }));
  });

  const serverOnly: Record<string, unknown> = {
    acl: { owners: [U.bob], editors: [], commenters: [], viewers: [] },
    aclReaders: [U.bob],
    aclWriters: [U.bob],
    ancestorIds: ['private'],
    computed: { f: 1 },
    plainTextPreview: 'spoof',
    parentId: 'private',
    parentType: 'page',
    deletedAt: 'now',
    archivedAt: 'now',
    explicitPermissions: [{ principal: U.bob, role: 'full_access' }],
    inheritPermissions: false,
    workspaceId: W2,
    databaseId: 'db3',
    publicShare: { enabled: true, token: 't' },
    teamspaceId: 't1',
    createdBy: U.bob,
    linkedPageIds: ['x'],
    mentionedUserIds: ['x'],
    rowNumber: 7,
    isDatabaseContainer: true,
  };
  for (const [field, value] of Object.entries(serverOnly)) {
    it(`server-only field "${field}" is denied`, async () => {
      await assertFails(upd(U.bob, 'pub', { [field]: value, ...stamp(U.bob) }));
      // Even the page owner.
      await assertFails(upd(U.owner, 'pub', { [field]: value, ...stamp(U.owner) }));
    });
  }

  it('acl.<bucket> field path is denied', async () => {
    await assertFails(upd(U.bob, 'pub', { 'acl.owners': [U.bob], ...stamp(U.bob) }));
  });

  it('updatedBy / lastEditedBy spoofing is denied', async () => {
    await assertFails(upd(U.bob, 'pub', { title: 'x', updatedBy: U.alice }));
    await assertFails(upd(U.bob, 'pub', { title: 'x', updatedBy: U.bob, lastEditedBy: U.alice }));
    await assertSucceeds(upd(U.bob, 'pub', { title: 'x', updatedBy: U.bob, lastEditedBy: U.bob }));
  });

  it('type checks: title string <= 2000, properties map, locked bool', async () => {
    await assertFails(upd(U.bob, 'pub', { title: 42, ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'pub', { title: 'x'.repeat(2001), ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'pub', { properties: 'nope', ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'pub', { locked: 'yes', ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'pub', { title: deleteField(), ...stamp(U.bob) }));
  });

  it('locked page only accepts unlocking', async () => {
    await assertFails(upd(U.bob, 'locked', { title: 'x', ...stamp(U.bob) }));
    await assertFails(upd(U.bob, 'locked', { 'properties.status': 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.bob, 'locked', { updatedAt: 'now', updatedBy: U.bob })); // touch without unlocking
    await assertFails(upd(U.bob, 'locked', { locked: false, title: 'x', updatedAt: 'now', updatedBy: U.bob }));
    await assertFails(upd(U.gus, 'locked', { locked: false, updatedAt: 'now', updatedBy: U.gus })); // not an editor
    await assertSucceeds(upd(U.bob, 'locked', { locked: false, updatedAt: 'now', updatedBy: U.bob }));
    // Once unlocked it is editable, and an editor can lock it again.
    await assertSucceeds(upd(U.bob, 'locked', { title: 'x', ...stamp(U.bob) }));
    await assertSucceeds(upd(U.bob, 'locked', { locked: true, updatedAt: 'now', updatedBy: U.bob }));
  });

  it('trashed page is not editable', async () => {
    await assertFails(upd(U.bob, 'trashed', { title: 'x', ...stamp(U.bob) }));
    await assertFails(upd(U.owner, 'trashed', { deletedAt: null, ...stamp(U.owner) })); // restore is server-side
  });

  it('create and delete are always denied', async () => {
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_pages', 'newpage'), page('newpage')));
    await assertFails(
      setDoc(doc(fs(env, U.alice), 'ws_pages', 'newpage2'), page('newpage2', { aclReaders: [U.alice], aclWriters: [U.alice] }))
    );
    await assertFails(deleteDoc(doc(fs(env, U.owner), 'ws_pages', 'pub')));
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_pages', 'private')));
    // setDoc over an existing page (full overwrite) is an update that touches server fields.
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_pages', 'pub'), page('pub', { aclReaders: [U.owner] })));
  });
});
