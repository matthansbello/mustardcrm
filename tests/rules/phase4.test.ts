import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { U, W, W2, fs, makeEnv, seed } from './helpers';

/**
 * Phase 4 (AI): server-only AI collections, owner-only chats and jobs, and the AI switches
 * clients must not be able to flip (page `aiExcluded`, teamspace `aiEnabled`, workspace settings).
 */

let env: RulesTestEnvironment;
const NOW = '2026-12-30T00:00:00.000Z';

const EXTRA: Record<string, Record<string, unknown>> = {
  'ws_embeddings/pub_0': { workspaceId: W, pageId: 'pub', chunkIndex: 0, text: 'secret chunk', aclReaders: [U.owner, `ws:${W}:member`] },
  [`ws_ai_usage/${W}__workspace_2026-12`]: { workspaceId: W, uid: null, month: '2026-12', inputTokens: 10 },
  [`ws_ai_usage/${W}_${U.alice}_2026-12`]: { workspaceId: W, uid: U.alice, month: '2026-12', inputTokens: 10 },
  'ws_exports/e1': { workspaceId: W, createdBy: U.admin, storagePath: 'exports/e1.zip' },
  'ws_ai_chats/c_alice': { id: 'c_alice', workspaceId: W, uid: U.alice, mode: 'ask', title: 'Q', messages: [], createdAt: NOW, updatedAt: NOW },
  'ws_ai_chats/c_bob': { id: 'c_bob', workspaceId: W, uid: U.bob, mode: 'agent', title: 'Q', messages: [], createdAt: NOW, updatedAt: NOW },
  'ws_ai_chats/c_sam': { id: 'c_sam', workspaceId: W, uid: U.sam, mode: 'ask', title: 'Q', messages: [], createdAt: NOW, updatedAt: NOW },
  'ws_ai_chats/c_eve': { id: 'c_eve', workspaceId: W2, uid: U.eve, mode: 'ask', title: 'Q', messages: [], createdAt: NOW, updatedAt: NOW },
  'ws_ai_jobs/j_alice': { id: 'j_alice', workspaceId: W, createdBy: U.alice, kind: 'meeting_notes', pageId: 'pub', status: 'running' },
  'ws_ai_jobs/j_bob': { id: 'j_bob', workspaceId: W, createdBy: U.bob, kind: 'meeting_notes', pageId: 'pub', status: 'done' },
  'ws_ai_index/pub': { workspaceId: W, pageId: 'pub', dueAt: null, textHash: 'x', status: 'indexed' },
  'ws_ai_actions/a1': { id: 'a1', workspaceId: W, uid: U.alice, tool: 'createPage', status: 'pending', args: {} },
  [`ws_workspaces/${W}`]: { id: W, name: 'Mustard', settings: { aiEnabled: true, defaultRole: 'member', timezone: 'Africa/Lagos', integrations: {} } },
  'ws_teamspaces/t1': { id: 't1', workspaceId: W, name: 'Sales', visibility: 'open', memberIds: [U.tina], aiEnabled: true },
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

const SERVER_ONLY = ['ws_embeddings/pub_0', `ws_ai_usage/${W}__workspace_2026-12`, `ws_ai_usage/${W}_${U.alice}_2026-12`, 'ws_exports/e1', 'ws_ai_index/pub', 'ws_ai_actions/a1'];

describe('server-only AI collections', () => {
  for (const path of SERVER_ONLY) {
    it(`${path.split('/')[0]}: no client reads or writes, not even the owner or an admin`, async () => {
      const [col, id] = path.split('/');
      for (const uid of [U.owner, U.admin, U.alice, U.bob]) {
        await assertFails(getDoc(doc(fs(env, uid), col, id)));
        await assertFails(setDoc(doc(fs(env, uid), col, id), { workspaceId: W, x: 1 }, { merge: true }));
        await assertFails(deleteDoc(doc(fs(env, uid), col, id)));
      }
      await assertFails(getDocs(query(collection(fs(env, U.owner), col), where('workspaceId', '==', W))));
      await assertFails(addDoc(collection(fs(env, U.alice), col), { workspaceId: W, uid: U.alice }));
    });
  }

  it('ws_ai_actions and ws_embeddings cannot be listed even with owner filters', async () => {
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_ai_actions'), where('workspaceId', '==', W), where('uid', '==', U.alice))));
    await assertFails(getDocs(query(collection(fs(env, U.bob), 'ws_embeddings'), where('workspaceId', '==', W), where('aclReaders', 'array-contains', `ws:${W}:member`))));
  });
});

describe('ws_ai_chats', () => {
  it('the owner can get and list theirs (filtered on workspaceId + uid)', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_ai_chats', 'c_alice')));
    await assertSucceeds(getDocs(query(collection(fs(env, U.alice), 'ws_ai_chats'), where('workspaceId', '==', W), where('uid', '==', U.alice))));
  });
  it("others can't read it, or list without the uid filter", async () => {
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_ai_chats', 'c_alice')));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_ai_chats', 'c_alice')));
    await assertFails(getDoc(doc(fs(env, U.admin), 'ws_ai_chats', 'c_alice')));
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_ai_chats'), where('workspaceId', '==', W))));
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_ai_chats'), where('uid', '==', U.alice))));
    await assertFails(getDoc(doc(fs(env, null), 'ws_ai_chats', 'c_alice')));
  });
  it('a suspended member loses access; another workspace stays separate', async () => {
    await assertFails(getDoc(doc(fs(env, U.sam), 'ws_ai_chats', 'c_sam')));
    await assertFails(getDoc(doc(fs(env, U.alice), 'ws_ai_chats', 'c_eve')));
  });
  it('clients never write chats (not even their own)', async () => {
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_ai_chats', 'c_alice'), { title: 'x' }));
    await assertFails(setDoc(doc(fs(env, U.alice), 'ws_ai_chats', 'c_new'), { id: 'c_new', workspaceId: W, uid: U.alice, messages: [], updatedAt: NOW }));
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_ai_chats', 'c_alice')));
  });
});

describe('ws_ai_jobs', () => {
  it('readable only by the person who started the job', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_ai_jobs', 'j_alice')));
    await assertSucceeds(getDocs(query(collection(fs(env, U.alice), 'ws_ai_jobs'), where('workspaceId', '==', W), where('createdBy', '==', U.alice))));
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_ai_jobs', 'j_alice')));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_ai_jobs', 'j_alice')));
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_ai_jobs'), where('workspaceId', '==', W))));
  });
  it('not writable by clients', async () => {
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_ai_jobs', 'j_alice'), { status: 'done' }));
    await assertFails(setDoc(doc(fs(env, U.alice), 'ws_ai_jobs', 'j_new'), { workspaceId: W, createdBy: U.alice, status: 'queued' }));
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_ai_jobs', 'j_alice')));
  });
});

describe('AI switches are server-controlled', () => {
  it('editors cannot set or clear aiExcluded on a page (alone or with allowed fields)', async () => {
    const stamp = { updatedAt: NOW, updatedBy: U.bob };
    await assertFails(updateDoc(doc(fs(env, U.bob), 'ws_pages', 'pub'), { aiExcluded: true, ...stamp }));
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_pages', 'pub'), { aiExcluded: true, updatedAt: NOW, updatedBy: U.owner }));
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_pages', 'private'), { title: 'x', aiExcluded: false, updatedAt: NOW, updatedBy: U.alice }));
    // Control: the same editor can still rename the page.
    await assertSucceeds(updateDoc(doc(fs(env, U.bob), 'ws_pages', 'pub'), { title: 'Renamed', ...stamp }));
  });
  it('nobody can flip a teamspace AI switch from the client', async () => {
    await assertFails(updateDoc(doc(fs(env, U.tina), 'ws_teamspaces', 't1'), { aiEnabled: false }));
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_teamspaces', 't1'), { aiEnabled: false }));
  });
  it('nobody can change workspace settings (AI on/off, limits) from the client', async () => {
    await assertFails(updateDoc(doc(fs(env, U.owner), 'ws_workspaces', W), { 'settings.aiEnabled': false }));
    await assertFails(updateDoc(doc(fs(env, U.admin), 'ws_workspaces', W), { 'settings.aiLimits': { userMonthlyTokens: 1e12 } }));
    await assertFails(setDoc(doc(fs(env, U.alice), 'ws_workspaces', W), { settings: { aiEnabled: true } }, { merge: true }));
  });
});

// Meeting-recording uploads (Storage rules) are tested in storage.test.ts.
