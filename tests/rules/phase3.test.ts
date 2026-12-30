import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { U, W, fs, makeEnv, seed, view } from './helpers';

/** Phase 3 collections: reminders, automations, integrations, chat webhooks, form views, page fields. */

let env: RulesTestEnvironment;
const NOW = '2026-12-01T00:00:00.000Z';

const EXTRA: Record<string, Record<string, unknown>> = {
  'ws_reminders/r_alice': { id: 'r_alice', workspaceId: W, pageId: 'row1', propertyId: 'due', userIds: [U.alice], fireAt: NOW, firedAt: null, label: 'Due' },
  'ws_reminders/r_bob': { id: 'r_bob', workspaceId: W, pageId: 'row1', propertyId: 'due2', userIds: [U.bob], fireAt: NOW, firedAt: null, label: 'Due' },
  'ws_automations/a_shared': { id: 'a_shared', workspaceId: W, databaseId: 'db1', containerPageId: 'dbc', name: 'Shared', enabled: true },
  'ws_automations/a_priv': { id: 'a_priv', workspaceId: W, databaseId: 'db2', containerPageId: 'dbcpriv', name: 'Private', enabled: true },
  'ws_automation_runs/run_shared': { id: 'run_shared', workspaceId: W, automationId: 'a_shared', containerPageId: 'dbc', status: 'success' },
  'ws_automation_runs/run_priv': { id: 'run_priv', workspaceId: W, automationId: 'a_priv', containerPageId: 'dbcpriv', status: 'success' },
  [`ws_integrations/${U.alice}_google`]: { id: `${U.alice}_google`, workspaceId: W, uid: U.alice, provider: 'google', features: ['calendar'] },
  'ws_chat_webhooks/hook1': { id: 'hook1', workspaceId: W, name: 'Team space', createdBy: U.admin },
  'ws_secrets_integrations/hook1': { url: 'https://chat.googleapis.com/v1/spaces/x/messages?key=secret' },
  'ws_calendar_links/l1': { workspaceId: W, pageId: 'row1', eventId: 'e1' },
  'ws_calendar_channels/c1': { workspaceId: W, token: 'secret' },
  'ws_views/vform': view('vform', 'db1', 'dbc', { type: 'form', form: { title: 'Intake', isPublic: true, publicToken: 'tok_abc', fields: [] } }),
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

describe('ws_reminders', () => {
  it('the person reminded can read theirs (query on workspaceId + userIds)', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_reminders', 'r_alice')));
    await assertSucceeds(getDocs(query(collection(fs(env, U.alice), 'ws_reminders'), where('workspaceId', '==', W), where('userIds', 'array-contains', U.alice))));
  });
  it("others can't read it, or list without the filter", async () => {
    await assertFails(getDoc(doc(fs(env, U.alice), 'ws_reminders', 'r_bob')));
    await assertFails(getDocs(query(collection(fs(env, U.alice), 'ws_reminders'), where('workspaceId', '==', W))));
    await assertFails(getDoc(doc(fs(env, U.eve), 'ws_reminders', 'r_alice')));
  });
  it('a suspended member loses access', async () => {
    await seed(env, { 'ws_reminders/r_sam': { id: 'r_sam', workspaceId: W, pageId: 'row1', userIds: [U.sam], fireAt: NOW, firedAt: null, label: 'x' } });
    await assertFails(getDoc(doc(fs(env, U.sam), 'ws_reminders', 'r_sam')));
  });
  it('nobody writes reminders from the client', async () => {
    await assertFails(setDoc(doc(fs(env, U.alice), 'ws_reminders', 'new'), { id: 'new', workspaceId: W, pageId: 'row1', userIds: [U.alice], fireAt: NOW, firedAt: null, label: 'x' }));
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_reminders', 'r_alice'), { firedAt: NOW }));
    await assertFails(deleteDoc(doc(fs(env, U.alice), 'ws_reminders', 'r_alice')));
  });
});

describe('ws_automations and runs', () => {
  it('readable with the database container', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.bob), 'ws_automations', 'a_shared')));
    await assertSucceeds(getDocs(query(collection(fs(env, U.bob), 'ws_automations'), where('containerPageId', '==', 'dbc'))));
    await assertSucceeds(getDocs(query(collection(fs(env, U.bob), 'ws_automation_runs'), where('containerPageId', '==', 'dbc'))));
  });
  it("hidden when the database isn't shared with you", async () => {
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_automations', 'a_priv')));
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_automation_runs', 'run_priv')));
    await assertFails(getDocs(query(collection(fs(env, U.bob), 'ws_automations'), where('workspaceId', '==', W))));
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_automations', 'a_priv')));
  });
  it('never written by clients, even by editors', async () => {
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_automations', 'a_priv'), { enabled: false }));
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_automations', 'a_new'), { id: 'a_new', workspaceId: W, containerPageId: 'dbc' }));
    await assertFails(setDoc(doc(fs(env, U.owner), 'ws_automation_runs', 'r_new'), { id: 'r_new', workspaceId: W, containerPageId: 'dbc' }));
  });
});

describe('integrations and secrets', () => {
  it('a Google connection is visible to its owner only', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.alice), 'ws_integrations', `${U.alice}_google`)));
    await assertFails(getDoc(doc(fs(env, U.bob), 'ws_integrations', `${U.alice}_google`)));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_integrations', `${U.alice}_google`)));
    await assertFails(updateDoc(doc(fs(env, U.alice), 'ws_integrations', `${U.alice}_google`), { features: [] }));
  });
  it('chat webhook names are visible to members, URLs to nobody', async () => {
    await assertSucceeds(getDoc(doc(fs(env, U.bob), 'ws_chat_webhooks', 'hook1')));
    await assertFails(getDoc(doc(fs(env, U.eve), 'ws_chat_webhooks', 'hook1')));
    await assertFails(setDoc(doc(fs(env, U.admin), 'ws_chat_webhooks', 'hook2'), { id: 'hook2', workspaceId: W, name: 'x' }));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_secrets_integrations', 'hook1')));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_calendar_links', 'l1')));
    await assertFails(getDoc(doc(fs(env, U.owner), 'ws_calendar_channels', 'c1')));
  });
});

describe('form views', () => {
  it('a client cannot mint a public form link', async () => {
    const v = view('vnew', 'db1', 'dbc', { type: 'form', createdBy: U.bob, updatedBy: U.bob, form: { title: 'x', isPublic: true, publicToken: 'guess', fields: [] } });
    await assertFails(setDoc(doc(fs(env, U.bob), 'ws_views', 'vnew'), v));
    const ok = view('vnew', 'db1', 'dbc', { type: 'form', createdBy: U.bob, updatedBy: U.bob, form: { title: 'x', isPublic: false, publicToken: null, fields: [] } });
    await assertSucceeds(setDoc(doc(fs(env, U.bob), 'ws_views', 'vnew'), ok));
  });
  it('editors can change fields but not the token or public switch', async () => {
    const ref = doc(fs(env, U.bob), 'ws_views', 'vform');
    await assertSucceeds(updateDoc(ref, { 'form.title': 'Intake form', updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { 'form.publicToken': 'mine', updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { 'form.isPublic': false, updatedBy: U.bob, updatedAt: NOW }));
  });
});

describe('server-only page fields', () => {
  it('clients cannot set template, recurrence or computed fields', async () => {
    const ref = doc(fs(env, U.bob), 'ws_pages', 'row1');
    await assertFails(updateDoc(ref, { isTemplate: true, updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { recurrence: { frequency: 'daily', enabled: true }, updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { 'computed.assigneeIds': [U.bob], updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { automationDepth: 0, updatedBy: U.bob, updatedAt: NOW }));
    await assertSucceeds(updateDoc(ref, { title: 'Fine', updatedBy: U.bob, updatedAt: NOW }));
  });
  it('clients cannot set sub-items or dependencies on a database', async () => {
    const ref = doc(fs(env, U.bob), 'ws_databases', 'db1');
    await assertFails(updateDoc(ref, { subItems: { parentPropertyId: 'a', childrenPropertyId: 'b' }, updatedBy: U.bob, updatedAt: NOW }));
    await assertFails(updateDoc(ref, { dependencies: { blockedByPropertyId: 'a', blockingPropertyId: 'b' }, updatedBy: U.bob, updatedAt: NOW }));
  });
});
