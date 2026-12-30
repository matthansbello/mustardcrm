import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';

export const PROJECT_ID = 'demo-mustard-ws';
export const W = 'w1';
export const W2 = 'w2';
export const M = `ws:${W}:member`;
export const M2 = `ws:${W2}:member`;
export const TS = 'ts:t1';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export async function makeEnv(opts: { storage?: boolean } = {}): Promise<RulesTestEnvironment> {
  return initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(resolve(ROOT, 'firestore.rules'), 'utf8') },
    ...(opts.storage ? { storage: { rules: readFileSync(resolve(ROOT, 'storage.rules'), 'utf8') } } : {}),
  });
}

/** Users in workspace w1 (plus eve, who only belongs to w2). */
export const U = {
  owner: 'u_owner',
  admin: 'u_admin',
  alice: 'u_alice', // member
  bob: 'u_bob', // member
  tina: 'u_tina', // member of teamspace t1
  gus: 'u_gus', // guest
  sam: 'u_sam', // suspended member
  ivy: 'u_ivy', // invited, not yet active
  eve: 'u_eve', // member of w2 only
  crm: 'u_crm', // active CRM user, no workspace membership
} as const;

const NOW = '2026-12-01T00:00:00.000Z';

export function page(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: W,
    teamspaceId: null,
    parentType: 'workspace',
    parentId: null,
    ancestorIds: [],
    sortKey: 'a0',
    title: `Page ${id}`,
    icon: null,
    cover: null,
    databaseId: null,
    properties: {},
    computed: {},
    isDatabaseContainer: false,
    containedDatabaseId: null,
    ydocRef: `ydocs/${W}/${id}`,
    plainTextPreview: '',
    linkedPageIds: [],
    mentionedUserIds: [],
    acl: { owners: [U.owner], editors: [M], commenters: [], viewers: [] },
    aclReaders: [U.owner, M],
    aclWriters: [U.owner, M],
    explicitPermissions: [],
    inheritPermissions: true,
    publicShare: { enabled: false },
    locked: false,
    archivedAt: null,
    deletedAt: null,
    createdAt: NOW,
    createdBy: U.owner,
    updatedAt: NOW,
    updatedBy: U.owner,
    lastEditedAt: NOW,
    lastEditedBy: U.owner,
    ...over,
  };
}

function member(ws: string, uid: string, role: string, status = 'active', principals: string[] = []) {
  return { id: `${ws}_${uid}`, workspaceId: ws, uid, role, status, principals, teamspaceIds: [] };
}

export const DOCS: Record<string, Record<string, unknown>> = {
  // --- workspaces + members ------------------------------------------------
  [`ws_workspaces/${W}`]: { id: W, name: 'Mustard' },
  [`ws_workspaces/${W2}`]: { id: W2, name: 'Other' },
  [`ws_members/${W}_${U.owner}`]: member(W, U.owner, 'owner'),
  [`ws_members/${W}_${U.admin}`]: member(W, U.admin, 'admin'),
  [`ws_members/${W}_${U.alice}`]: member(W, U.alice, 'member'),
  [`ws_members/${W}_${U.bob}`]: member(W, U.bob, 'member'),
  [`ws_members/${W}_${U.tina}`]: member(W, U.tina, 'member', 'active', [TS]),
  [`ws_members/${W}_${U.gus}`]: member(W, U.gus, 'guest'),
  [`ws_members/${W}_${U.sam}`]: member(W, U.sam, 'member', 'suspended'),
  [`ws_members/${W}_${U.ivy}`]: member(W, U.ivy, 'member', 'invited'),
  [`ws_members/${W2}_${U.eve}`]: member(W2, U.eve, 'owner'),
  ['ws_teamspaces/t1']: { id: 't1', workspaceId: W, name: 'Sales', visibility: 'open', memberIds: [U.tina] },
  ['ws_teamspaces/t2']: { id: 't2', workspaceId: W2, name: 'Other', visibility: 'open', memberIds: [U.eve] },

  // --- pages -------------------------------------------------------------
  // Shared with every member as editor.
  'ws_pages/pub': page('pub'),
  // Members can only view.
  'ws_pages/viewonly': page('viewonly', { aclReaders: [U.owner, M], aclWriters: [U.owner] }),
  // Alice's private page.
  'ws_pages/private': page('private', {
    createdBy: U.alice,
    acl: { owners: [U.alice], editors: [], commenters: [], viewers: [] },
    aclReaders: [U.alice],
    aclWriters: [U.alice],
  }),
  // Members edit; the guest can view.
  'ws_pages/guestview': page('guestview', { aclReaders: [U.owner, M, U.gus], aclWriters: [U.owner, M] }),
  // Guest can edit; members have no access.
  'ws_pages/guestedit': page('guestedit', { aclReaders: [U.owner, U.gus], aclWriters: [U.owner, U.gus] }),
  // Bob is an explicit viewer only (not via member token).
  'ws_pages/bobview': page('bobview', { aclReaders: [U.owner, U.bob], aclWriters: [U.owner] }),
  // Teamspace page (closed teamspace: only ts:t1 + owner).
  'ws_pages/tspage': page('tspage', { teamspaceId: 't1', aclReaders: [TS, U.owner], aclWriters: [TS, U.owner] }),
  'ws_pages/locked': page('locked', { locked: true }),
  'ws_pages/trashed': page('trashed', { deletedAt: NOW }),
  // Database containers.
  'ws_pages/dbc': page('dbc', { isDatabaseContainer: true, containedDatabaseId: 'db1' }),
  'ws_pages/dbcview': page('dbcview', {
    isDatabaseContainer: true,
    containedDatabaseId: 'db3',
    aclReaders: [U.owner, M],
    aclWriters: [U.owner],
  }),
  'ws_pages/dbcpriv': page('dbcpriv', {
    isDatabaseContainer: true,
    containedDatabaseId: 'db2',
    aclReaders: [U.alice],
    aclWriters: [U.alice],
  }),
  // Rows of db1.
  'ws_pages/row1': page('row1', { databaseId: 'db1', parentType: 'database', parentId: 'db1', ancestorIds: ['dbc'] }),
  'ws_pages/row2': page('row2', { databaseId: 'db1', parentType: 'database', parentId: 'db1', ancestorIds: ['dbc'] }),
  'ws_pages/rowpriv': page('rowpriv', {
    databaseId: 'db1',
    parentType: 'database',
    parentId: 'db1',
    ancestorIds: ['dbc'],
    aclReaders: [U.alice],
    aclWriters: [U.alice],
  }),
  // Another workspace's page.
  'ws_pages/w2page': page('w2page', { workspaceId: W2, aclReaders: [M2], aclWriters: [M2], createdBy: U.eve }),

  // --- databases + views ---------------------------------------------------
  'ws_databases/db1': database('db1', 'dbc'),
  'ws_databases/db2': database('db2', 'dbcpriv'),
  'ws_databases/db3': database('db3', 'dbcview'),
  'ws_views/v1': view('v1', 'db1', 'dbc'),
  'ws_views/v2': view('v2', 'db2', 'dbcpriv'),
  'ws_views/v3': view('v3', 'db3', 'dbcview'),

  // --- per-user refs -------------------------------------------------------
  [`ws_favorites/${U.alice}_pub`]: ref(U.alice, 'pub'),
  [`ws_favorites/${U.bob}_pub`]: ref(U.bob, 'pub'),
  [`ws_favorites/${U.sam}_pub`]: ref(U.sam, 'pub'),
  [`ws_recents/${U.alice}_pub`]: ref(U.alice, 'pub'),
  [`ws_recents/${U.alice}_dbc`]: ref(U.alice, 'dbc', '2026-12-02T00:00:00.000Z'),
  [`ws_recents/${U.bob}_pub`]: ref(U.bob, 'pub'),
  [`ws_recents/${U.sam}_pub`]: ref(U.sam, 'pub'),

  // --- notifications + activity ---------------------------------------------
  'ws_notifications/n_alice': notification('n_alice', U.alice),
  'ws_notifications/n_bob': notification('n_bob', U.bob),
  'ws_notifications/n_sam': notification('n_sam', U.sam),
  'ws_activity/a_pub': { id: 'a_pub', workspaceId: W, pageId: 'pub', actorId: U.owner, kind: 'edited', at: NOW },
  'ws_activity/a_private': {
    id: 'a_private',
    workspaceId: W,
    pageId: 'private',
    actorId: U.alice,
    kind: 'edited',
    at: NOW,
  },

  // --- server-only ---------------------------------------------------------
  'ws_secrets_oauth/s1': { uid: U.owner, workspaceId: W, refreshToken: 'x' },
  'ws_automation_runs/r1': { workspaceId: W },
  'ws_ai_usage/x1': { workspaceId: W, uid: U.owner },

  // --- CRM -----------------------------------------------------------------
  'organizations/org_mustard': { id: 'org_mustard', name: 'Mustard' },
  [`organizations/org_mustard/users/${U.crm}`]: { id: U.crm, orgId: 'org_mustard', role: 'rep', status: 'active' },
  ['organizations/org_mustard/users/u_crm_suspended']: {
    id: 'u_crm_suspended',
    orgId: 'org_mustard',
    role: 'rep',
    status: 'suspended',
  },
  'organizations/org_mustard/users/u_crm_admin': { id: 'u_crm_admin', orgId: 'org_mustard', role: 'admin', status: 'active' },
  'organizations/org_mustard/users/u_crm_mgr': { id: 'u_crm_mgr', orgId: 'org_mustard', role: 'manager', status: 'active' },
  'organizations/org_mustard/users/u_crm_rep2': { id: 'u_crm_rep2', orgId: 'org_mustard', role: 'rep', status: 'active' },
  // Per-person contacts (ADR-021): x is u_crm's, y is rep2's, z is rep2's shared with u_crm.
  'organizations/org_mustard/contacts/x': { id: 'x', orgId: 'org_mustard', name: 'Contact X', ownerId: U.crm, visibleTo: [U.crm] },
  'organizations/org_mustard/contacts/y': { id: 'y', orgId: 'org_mustard', name: 'Contact Y', ownerId: 'u_crm_rep2', visibleTo: ['u_crm_rep2'] },
  'organizations/org_mustard/contacts/z': { id: 'z', orgId: 'org_mustard', name: 'Contact Z', ownerId: 'u_crm_rep2', visibleTo: ['u_crm_rep2', U.crm] },
  'organizations/org_mustard/contacts/legacy': { id: 'legacy', orgId: 'org_mustard', name: 'Old contact', ownerId: U.crm },
  'organizations/org_mustard/contacts/y/activity/a1': { id: 'a1', contactId: 'y', type: 'note' },
  'organizations/org_mustard/contacts/z/activity/a1': { id: 'a1', contactId: 'z', type: 'note' },
  'organizations/org_mustard/sequences/s1': {
    id: 's1',
    orgId: 'org_mustard',
    createdBy: U.crm,
    status: 'active',
    steps: [],
    settings: { senderUserIds: [U.crm] },
  },
  'organizations/org_mustard/invites/inv_old': { id: 'inv_old', orgId: 'org_mustard', email: 'old@x.com', role: 'rep', status: 'pending' },
  [`tokens/${U.crm}`]: { accessToken: 'secret' },
};

function database(id: string, containerPageId: string) {
  return {
    id,
    workspaceId: W,
    containerPageId,
    inline: false,
    title: `DB ${id}`,
    description: '',
    properties: {
      title: { id: 'title', name: 'Name', type: 'title' },
      status: { id: 'status', name: 'Status', type: 'select', options: [] },
    },
    propertyOrder: ['title', 'status'],
    titlePropertyId: 'title',
    defaultTemplateId: null,
    rowCount: 2,
    rowCounter: 2,
    createdAt: NOW,
    createdBy: U.owner,
    updatedAt: NOW,
    updatedBy: U.owner,
  };
}

export function view(id: string, databaseId: string, containerPageId: string, over: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: W,
    databaseId,
    containerPageId,
    name: 'Table',
    type: 'table',
    sortKey: 'a0',
    filter: null,
    sorts: [],
    visibleProperties: ['title', 'status'],
    propertyWidths: {},
    calculations: {},
    createdAt: NOW,
    createdBy: U.owner,
    updatedAt: NOW,
    updatedBy: U.owner,
    ...over,
  };
}

function ref(uid: string, pageId: string, updatedAt = NOW) {
  return { id: `${uid}_${pageId}`, uid, workspaceId: W, pageId, sortKey: 'a0', createdAt: NOW, updatedAt };
}

function notification(id: string, recipientId: string) {
  return {
    id,
    workspaceId: W,
    recipientId,
    type: 'mention',
    pageId: 'pub',
    actorId: U.owner,
    payload: { snippet: 'hello' },
    readAt: null,
    archivedAt: null,
    createdAt: NOW,
  };
}

export async function seed(env: RulesTestEnvironment, extra: Record<string, Record<string, unknown>> = {}) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await Promise.all(Object.entries({ ...DOCS, ...extra }).map(([path, data]) => setDoc(doc(db, path), data)));
  });
}

/** Write with rules disabled (e.g. a server-side ACL recompute). */
export async function adminWrite(env: RulesTestEnvironment, path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), data, { merge: true });
  });
}

export function as(env: RulesTestEnvironment, uid: string | null): RulesTestContext {
  return uid ? env.authenticatedContext(uid) : env.unauthenticatedContext();
}

export function fs(env: RulesTestEnvironment, uid: string | null) {
  return as(env, uid).firestore();
}
