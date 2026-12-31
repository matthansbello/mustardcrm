import { purgePageTree } from '@/lib/workspace/core/purge';
import 'server-only';
import { createAiAccessChecker } from '@/lib/workspace/core/ai/access';
import { FieldValue, type DocumentReference, type Firestore, type WriteBatch } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { COLLECTIONS, ydocSnapshotPath, uploadFolder } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import {
  canEdit,
  canView,
  computeAcl,
  defaultRootPermissions,
  flattenAcl,
  hasFullAccess,
  isWorkspaceAdmin,
  memberToken,
  teamspaceToken,
} from '@/lib/workspace/shared/permissions';
import { defaultDatabaseSchema } from '@/lib/workspace/shared/properties';
import { sanitizeProperties } from '@/lib/workspace/shared/propertyValues';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { keyAfter, keyBetween, lastKey } from '@/lib/workspace/shared/sortKey';
import type {
  Database,
  DatabaseView,
  Page,
  PageAcl,
  PageIcon,
  Permission,
  PropertyValue,
  Teamspace,
} from '@/lib/workspace/shared/types';
import { loadSnapshot, remapSnapshot } from './content';
import { HttpError, nowIso, type WsContext } from './context';

const pagesCol = (db: Firestore) => db.collection(COLLECTIONS.pages);

/** Max pages touched by one synchronous subtree operation (move / share / duplicate). */
const MAX_SUBTREE = 2000;

// ---------------------------------------------------------------------------
// Loading + access checks
// ---------------------------------------------------------------------------

export async function loadPage(ctx: WsContext, pageId: string): Promise<Page> {
  const snap = await pagesCol(ctx.db).doc(pageId).get();
  if (!snap.exists) throw new HttpError(404, 'Page not found.', 'not_found');
  const page = snap.data() as Page;
  if (page.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Page not found.', 'not_found');
  return page;
}

export function assertCanView(ctx: WsContext, page: Page) {
  if (!canView(page, ctx.principals)) throw new HttpError(404, 'Page not found.', 'not_found');
}

export function assertCanEdit(ctx: WsContext, page: Page) {
  assertCanView(ctx, page);
  if (!canEdit(page, ctx.principals)) throw new HttpError(403, 'You only have view access to this page.', 'forbidden');
}

export function assertFullAccess(ctx: WsContext, page: Page) {
  assertCanView(ctx, page);
  if (!hasFullAccess(page, ctx.principals) && !isWorkspaceAdmin(ctx.member?.role)) {
    throw new HttpError(403, 'You need full access to do that.', 'forbidden');
  }
}

async function loadDatabase(ctx: WsContext, databaseId: string): Promise<Database> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  if (!snap.exists) throw new HttpError(404, 'Database not found.', 'not_found');
  const database = snap.data() as Database;
  if (database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  return database;
}

async function loadTeamspace(ctx: WsContext, teamspaceId: string): Promise<Teamspace> {
  const snap = await ctx.db.collection(COLLECTIONS.teamspaces).doc(teamspaceId).get();
  const ts = snap.data() as Teamspace | undefined;
  if (!ts || ts.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Teamspace not found.', 'not_found');
  if (ts.archivedAt) throw new HttpError(409, `${ts.name} is archived.`, 'archived');
  if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests cannot add pages to teamspaces.', 'forbidden');
  if (!ctx.principals.includes(teamspaceToken(ts.id)) && !isWorkspaceAdmin(ctx.member?.role)) {
    throw new HttpError(403, `Join ${ts.name} to add pages to it.`, 'forbidden');
  }
  return ts;
}

/** Every page below `pageId` (any depth, including database rows), unordered. */
async function loadDescendants(db: Firestore, pageId: string): Promise<Page[]> {
  const snap = await pagesCol(db).where('ancestorIds', 'array-contains', pageId).limit(MAX_SUBTREE + 1).get();
  if (snap.size > MAX_SUBTREE) {
    throw new HttpError(413, `This page has more than ${MAX_SUBTREE} sub-pages; that operation isn't supported yet.`, 'too_large');
  }
  return snap.docs.map((d) => d.data() as Page);
}

// ---------------------------------------------------------------------------
// Placement: where a page sits and which ACL it inherits
// ---------------------------------------------------------------------------

interface Placement {
  teamspaceId: string | null;
  parentType: Page['parentType'];
  parentId: string | null;
  databaseId: string | null;
  ancestorIds: string[];
  /** ACL inherited from the parent (null at the root of a section). */
  parentAcl: PageAcl | null;
  /** Explicit permissions for a page created at the root of this section. */
  rootPermissions: Permission[] | null;
  /** Existing siblings' sort keys, to append at the end. */
  siblingKeys: () => Promise<string | null>;
  database?: Database;
  containerPage?: Page;
}

async function lastSiblingKey(db: Firestore, field: 'parentId', value: string | null, extra?: (p: Page) => boolean) {
  const snap = await pagesCol(db).where(field, '==', value).select('sortKey', 'createdBy', 'parentType', 'teamspaceId', 'workspaceId').get();
  const siblings = snap.docs.map((d) => d.data() as Page).filter((p) => !extra || extra(p));
  return lastKey(siblings);
}

async function lastRowKey(db: Firestore, databaseId: string) {
  const snap = await pagesCol(db).where('databaseId', '==', databaseId).select('sortKey').get();
  return lastKey(snap.docs.map((d) => d.data() as { sortKey: string }));
}

async function resolvePlacement(ctx: WsContext, parent: ParentRef): Promise<Placement> {
  switch (parent.type) {
    case 'teamspace': {
      const ts = await loadTeamspace(ctx, parent.id);
      return {
        teamspaceId: ts.id,
        parentType: 'teamspace',
        parentId: ts.id,
        databaseId: null,
        ancestorIds: [],
        parentAcl: null,
        // Teamspace members get the teamspace's default role (Phase 2); the creator owns it.
        rootPermissions: [
          { principal: ctx.uid, role: 'full_access' },
          { principal: teamspaceToken(ts.id), role: ts.defaultPageRole || 'can_edit' },
        ],
        siblingKeys: () => lastSiblingKey(ctx.db, 'parentId', ts.id),
      };
    }
    case 'private':
      return {
        teamspaceId: null,
        parentType: 'workspace',
        parentId: null,
        databaseId: null,
        ancestorIds: [],
        parentAcl: null,
        rootPermissions: defaultRootPermissions(ctx.uid, ctx.workspaceId, 'private'),
        siblingKeys: () =>
          lastSiblingKey(ctx.db, 'parentId', null, (p) => p.workspaceId === ctx.workspaceId && p.parentType === 'workspace' && p.createdBy === ctx.uid),
      };
    case 'page': {
      const host = await loadPage(ctx, parent.id);
      assertCanEdit(ctx, host);
      if (host.deletedAt) throw new HttpError(409, 'That page is in the trash.', 'trashed');
      if (host.archivedAt) throw new HttpError(409, 'That page is archived.', 'archived');
      if (host.locked) throw new HttpError(423, 'That page is locked.', 'locked');
      return {
        teamspaceId: host.teamspaceId,
        parentType: 'page',
        parentId: host.id,
        databaseId: null,
        ancestorIds: [...host.ancestorIds, host.id],
        parentAcl: host.acl,
        rootPermissions: null,
        siblingKeys: () => lastSiblingKey(ctx.db, 'parentId', host.id),
        containerPage: host,
      };
    }
    case 'database': {
      const database = await loadDatabase(ctx, parent.id);
      const container = await loadPage(ctx, database.containerPageId);
      assertCanEdit(ctx, container);
      if (container.deletedAt) throw new HttpError(409, 'That database is in the trash.', 'trashed');
      if (container.archivedAt) throw new HttpError(409, 'That database is archived.', 'archived');
      return {
        teamspaceId: container.teamspaceId,
        parentType: 'database',
        parentId: database.id,
        databaseId: database.id,
        ancestorIds: [...container.ancestorIds, container.id],
        parentAcl: container.acl,
        rootPermissions: null,
        siblingKeys: () => lastRowKey(ctx.db, database.id),
        database,
        containerPage: container,
      };
    }
  }
}

function aclFields(explicit: Permission[], inherit: boolean, parentAcl: PageAcl | null) {
  const acl = computeAcl(explicit, inherit, parentAcl);
  return { acl, ...flattenAcl(acl) };
}

function basePage(ctx: WsContext, id: string, placement: Placement, explicit: Permission[], inherit: boolean, now: string): Page {
  return {
    id,
    workspaceId: ctx.workspaceId,
    teamspaceId: placement.teamspaceId,
    parentType: placement.parentType,
    parentId: placement.parentId,
    ancestorIds: placement.ancestorIds,
    sortKey: 'a0',
    title: '',
    icon: null,
    cover: null,
    databaseId: placement.databaseId,
    properties: {},
    computed: {},
    isDatabaseContainer: false,
    containedDatabaseId: null,
    ydocRef: id,
    plainTextPreview: '',
    linkedPageIds: [],
    mentionedUserIds: [],
    ...aclFields(explicit, inherit, placement.parentAcl),
    explicitPermissions: explicit,
    inheritPermissions: inherit,
    publicShare: { enabled: false, allowDuplicate: false, indexable: false },
    locked: false,
    archivedAt: null,
    deletedAt: null,
    deletedWithId: null,
    templateOf: null,
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
    lastEditedAt: now,
    lastEditedBy: ctx.uid,
  };
}

function newDatabaseDocs(ctx: WsContext, containerPageId: string, title: string, inline: boolean, now: string) {
  const databaseId = newId();
  const schema = defaultDatabaseSchema();
  const database: Database = {
    id: databaseId,
    workspaceId: ctx.workspaceId,
    containerPageId,
    inline,
    title,
    description: '',
    ...schema,
    defaultTemplateId: null,
    rowCount: 0,
    rowCounter: 0,
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
  };
  const view: DatabaseView = {
    id: newId(),
    workspaceId: ctx.workspaceId,
    databaseId,
    containerPageId,
    name: 'Table',
    type: 'table',
    sortKey: keyAfter(null),
    filter: null,
    sorts: [],
    groupBy: null,
    visibleProperties: schema.propertyOrder,
    propertyWidths: {},
    calculations: {},
    openPagesIn: 'side_peek',
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
  };
  return { database, view };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateResult {
  page: Page | null;
  database: Database | null;
  view: DatabaseView | null;
}

export async function createPage(
  ctx: WsContext,
  input: {
    parent: ParentRef;
    kind: 'page' | 'database';
    inline?: boolean;
    title?: string;
    icon?: PageIcon | null;
    sortKey?: string;
    properties?: Record<string, unknown>;
    isTemplate?: boolean;
  }
): Promise<CreateResult> {
  const placement = await resolvePlacement(ctx, input.parent);
  const now = nowIso();
  const db = ctx.db;

  // Inline database: embedded in the host page, no new page.
  if (input.kind === 'database' && input.inline) {
    if (input.parent.type !== 'page' || !placement.containerPage) {
      throw new HttpError(400, 'Inline databases must be created inside a page.', 'bad_request');
    }
    const { database, view } = newDatabaseDocs(ctx, placement.containerPage.id, input.title?.trim() || 'Untitled database', true, now);
    const batch = db.batch();
    batch.set(db.collection(COLLECTIONS.databases).doc(database.id), database);
    batch.set(db.collection(COLLECTIONS.views).doc(view.id), view);
    await batch.commit();
    return { page: null, database, view };
  }

  const pageId = newId();
  const isRoot = placement.rootPermissions !== null;
  const page = basePage(ctx, pageId, placement, placement.rootPermissions ?? [], !isRoot, now);
  page.title = (input.title || '').trim().slice(0, 2000);
  page.icon = input.icon ?? null;
  page.sortKey = input.sortKey ? safeKey(input.sortKey) : keyAfter(await placement.siblingKeys());

  if (placement.database && input.isTemplate) {
    // Row template: lives in the database but has no row number and isn't counted.
    page.properties = sanitizeProperties(placement.database.properties, input.properties ?? {});
    page.isTemplate = true;
    page.title = page.title || 'New template';
    await pagesCol(db).doc(pageId).set(page);
    return { page, database: null, view: null };
  }

  if (placement.database) {
    // Database row: allocate the unique-id number and count it, atomically.
    const database = placement.database;
    page.properties = sanitizeProperties(database.properties, input.properties ?? {});
    const dbRef = db.collection(COLLECTIONS.databases).doc(database.id);
    await db.runTransaction(async (tx) => {
      const fresh = (await tx.get(dbRef)).data() as Database;
      const rowNumber = (fresh.rowCounter || 0) + 1;
      page.rowNumber = rowNumber;
      tx.update(dbRef, { rowCounter: rowNumber, rowCount: (fresh.rowCount || 0) + 1 });
      tx.set(pagesCol(db).doc(pageId), page);
    });
    return { page, database: null, view: null };
  }

  if (input.kind === 'database') {
    const { database, view } = newDatabaseDocs(ctx, pageId, page.title || 'Untitled database', false, now);
    page.isDatabaseContainer = true;
    page.containedDatabaseId = database.id;
    const batch = db.batch();
    batch.set(pagesCol(db).doc(pageId), page);
    batch.set(db.collection(COLLECTIONS.databases).doc(database.id), database);
    batch.set(db.collection(COLLECTIONS.views).doc(view.id), view);
    await batch.commit();
    return { page, database, view };
  }

  await pagesCol(db).doc(pageId).set(page);
  return { page, database: null, view: null };
}

/** Bulk-create rows (CSV import, templates). Up to 500 per call. */
export async function createRows(
  ctx: WsContext,
  databaseId: string,
  rows: { title: string; properties: Record<string, unknown>; sortKey?: string }[]
): Promise<{ created: number; ids: string[] }> {
  const placement = await resolvePlacement(ctx, { type: 'database', id: databaseId });
  const database = placement.database!;
  const dbRef = ctx.db.collection(COLLECTIONS.databases).doc(database.id);
  const now = nowIso();
  const ids: string[] = [];
  const startKey = await placement.siblingKeys();
  await ctx.db.runTransaction(async (tx) => {
    const fresh = (await tx.get(dbRef)).data() as Database;
    let counter = fresh.rowCounter || 0;
    let prevKey: string | null = startKey;
    for (const row of rows) {
      const id = newId();
      const page = basePage(ctx, id, placement, [], true, now);
      page.title = row.title.trim().slice(0, 2000);
      page.properties = sanitizeProperties(database.properties, row.properties);
      counter += 1;
      page.rowNumber = counter;
      page.sortKey = row.sortKey ? safeKey(row.sortKey) : keyAfter(prevKey);
      prevKey = page.sortKey;
      tx.set(pagesCol(ctx.db).doc(id), page);
      ids.push(id);
    }
    tx.update(dbRef, { rowCounter: counter, rowCount: (fresh.rowCount || 0) + rows.length, updatedAt: now });
  });
  return { created: ids.length, ids };
}

function safeKey(key: string): string {
  try {
    keyBetween(key, null);
    return key;
  } catch {
    throw new HttpError(400, 'Invalid sort key.', 'bad_request');
  }
}

// ---------------------------------------------------------------------------
// Subtree ACL / ancestry recomputation (move + permission changes)
// ---------------------------------------------------------------------------

/**
 * Recompute `acl` (and optionally ancestry/teamspace) for every descendant of `root`,
 * parents before children. `root` must already hold its new values.
 */
async function rewriteSubtree(
  ctx: WsContext,
  root: Page,
  opts: { oldAncestorIds?: string[] } = {}
): Promise<number> {
  const descendants = await loadDescendants(ctx.db, root.id);
  const aclById = new Map<string, PageAcl>([[root.id, root.acl]]);
  const ancestorsById = new Map<string, string[]>([[root.id, root.ancestorIds]]);
  const now = nowIso();

  // Parents first: fewer ancestors means higher in the tree.
  descendants.sort((a, b) => a.ancestorIds.length - b.ancestorIds.length);

  const writer = new BatchWriter(ctx.db);
  for (const page of descendants) {
    const ancestorIds = opts.oldAncestorIds
      ? [...root.ancestorIds, root.id, ...page.ancestorIds.slice(page.ancestorIds.indexOf(root.id) + 1)]
      : page.ancestorIds;
    const aclParentId = ancestorIds[ancestorIds.length - 1];
    const parentAcl = aclById.get(aclParentId) ?? null;
    const acl = computeAcl(page.explicitPermissions || [], page.inheritPermissions !== false, parentAcl);
    aclById.set(page.id, acl);
    ancestorsById.set(page.id, ancestorIds);
    writer.update(pagesCol(ctx.db).doc(page.id), {
      acl,
      ...flattenAcl(acl),
      ancestorIds,
      teamspaceId: root.teamspaceId,
      updatedAt: now,
      updatedBy: ctx.uid,
    });
  }
  await writer.flush();
  return descendants.length;
}

/** Firestore batches are capped at 500 writes; this splits transparently. */
class BatchWriter {
  private batch: WriteBatch;
  private count = 0;
  private pending: Promise<unknown>[] = [];
  constructor(private db: Firestore) {
    this.batch = db.batch();
  }
  private roll() {
    if (this.count >= 450) {
      this.pending.push(this.batch.commit());
      this.batch = this.db.batch();
      this.count = 0;
    }
  }
  set(ref: DocumentReference, data: object) {
    this.batch.set(ref, data);
    this.count++;
    this.roll();
  }
  update(ref: DocumentReference, data: Record<string, unknown>) {
    this.batch.update(ref, data);
    this.count++;
    this.roll();
  }
  delete(ref: DocumentReference) {
    this.batch.delete(ref);
    this.count++;
    this.roll();
  }
  async flush() {
    if (this.count > 0) this.pending.push(this.batch.commit());
    await Promise.all(this.pending);
  }
}

// ---------------------------------------------------------------------------
// Move
// ---------------------------------------------------------------------------

export async function movePage(ctx: WsContext, pageId: string, parent: ParentRef, sortKey?: string): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  assertCanEdit(ctx, page);
  if (page.databaseId) throw new HttpError(400, 'Database rows can’t be moved out of their database.', 'bad_request');
  if (page.deletedAt) throw new HttpError(409, 'Restore the page before moving it.', 'trashed');
  if (parent.type === 'database') throw new HttpError(400, 'Pages can’t be moved into a database.', 'bad_request');
  if (parent.type === 'page' && (parent.id === page.id)) {
    throw new HttpError(400, 'A page can’t be moved into itself.', 'bad_request');
  }

  const placement = await resolvePlacement(ctx, parent);
  if (placement.ancestorIds.includes(page.id)) {
    throw new HttpError(400, 'A page can’t be moved inside one of its own sub-pages.', 'bad_request');
  }

  // Reordering under the same parent only needs edit access. Moving somewhere else changes
  // who can see the page (and makes the mover a full-access owner at a section root), so it
  // needs full access, like changing sharing does.
  const sameParent = placement.parentType === page.parentType && placement.parentId === page.parentId;
  if (!sameParent) assertFullAccess(ctx, page);

  const wasRoot = page.parentType === 'workspace' || page.parentType === 'teamspace';
  const toRoot = placement.rootPermissions !== null;

  // Root pages carry the section's default grants as explicit permissions. When a page
  // changes section those defaults must not travel with it (e.g. a teamspace page moved
  // into Private must stop being visible to the whole workspace).
  let explicit = page.explicitPermissions || [];
  if (wasRoot && !sameParent) {
    const sectionTokens = new Set([memberToken(ctx.workspaceId), ...(page.teamspaceId ? [teamspaceToken(page.teamspaceId)] : [])]);
    explicit = explicit.filter((p) => !sectionTokens.has(p.principal));
  }
  if (toRoot) {
    const merged = new Map(explicit.map((p) => [p.principal, p] as const));
    for (const p of placement.rootPermissions!) merged.set(p.principal, p);
    explicit = [...merged.values()];
    if (!explicit.some((p) => p.role === 'full_access')) explicit.push({ principal: ctx.uid, role: 'full_access' });
  } else if (wasRoot) {
    // Moving under a page: inherit everything, keep only extra people the page was shared with.
    explicit = explicit.filter((p) => p.principal !== page.createdBy || p.role !== 'full_access');
  }
  const inherit = !toRoot;

  const oldAncestorIds = page.ancestorIds;
  const updated: Page = {
    ...page,
    teamspaceId: placement.teamspaceId,
    parentType: placement.parentType,
    parentId: placement.parentId,
    ancestorIds: placement.ancestorIds,
    sortKey: sortKey ? safeKey(sortKey) : keyAfter(await placement.siblingKeys()),
    explicitPermissions: explicit,
    inheritPermissions: inherit,
    ...aclFields(explicit, inherit, placement.parentAcl),
    updatedAt: nowIso(),
    updatedBy: ctx.uid,
  };

  await pagesCol(ctx.db).doc(page.id).set(updated);
  await rewriteSubtree(ctx, updated, { oldAncestorIds });
  return updated;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export async function setPermissions(
  ctx: WsContext,
  pageId: string,
  explicitPermissions: Permission[],
  inheritPermissions: boolean
): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  assertFullAccess(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'Restore the page before changing who can see it.', 'trashed');
  return writePermissions(ctx, page, explicitPermissions, inheritPermissions);
}

/**
 * Store explicit permissions and recompute the effective ACL of the page and its subtree.
 * No access check: callers check (setPermissions, teamspace default-role changes).
 */
export async function writePermissions(
  ctx: WsContext,
  page: Page,
  explicitPermissions: Permission[],
  inheritPermissions: boolean
): Promise<Page> {
  const pageId = page.id;
  if (page.databaseId) throw new HttpError(400, 'Rows share their database’s permissions.', 'bad_request');

  const isRoot = page.parentType === 'workspace' || page.parentType === 'teamspace';
  const inherit = isRoot ? false : inheritPermissions;

  // De-duplicate and validate principals: uids of members, or this workspace's group token.
  const valid = new Map<string, Permission>();
  for (const p of explicitPermissions) {
    if (p.principal.startsWith('ws:') && p.principal !== memberToken(ctx.workspaceId)) continue;
    valid.set(p.principal, p);
  }
  const explicit = [...valid.values()];

  let parentAcl: PageAcl | null = null;
  if (inherit) {
    const parentId = page.ancestorIds[page.ancestorIds.length - 1];
    if (parentId) parentAcl = (await loadPage(ctx, parentId)).acl;
  }
  const next = aclFields(explicit, inherit, parentAcl);

  // Never let someone lock themselves (and everyone) out: someone must keep full access.
  if (next.acl.owners.length === 0) {
    throw new HttpError(400, 'At least one person needs full access to this page.', 'bad_request');
  }

  const updated: Page = {
    ...page,
    explicitPermissions: explicit,
    inheritPermissions: inherit,
    ...next,
    updatedAt: nowIso(),
    updatedBy: ctx.uid,
  };
  await pagesCol(ctx.db).doc(page.id).set(updated);
  await rewriteSubtree(ctx, updated);
  return updated;
}

// ---------------------------------------------------------------------------
// Trash / restore / archive / purge
// ---------------------------------------------------------------------------

export async function trashPage(ctx: WsContext, pageId: string): Promise<void> {
  const page = await loadPage(ctx, pageId);
  assertCanEdit(ctx, page);
  if (page.deletedAt) return;
  const now = nowIso();
  const writer = new BatchWriter(ctx.db);
  const patch = { deletedAt: now, deletedWithId: page.id, updatedAt: now, updatedBy: ctx.uid };
  writer.update(pagesCol(ctx.db).doc(page.id), patch);
  for (const d of await loadDescendants(ctx.db, page.id)) {
    if (!d.deletedAt) writer.update(pagesCol(ctx.db).doc(d.id), patch);
  }
  if (page.databaseId && !page.isTemplate) await bumpRowCount(ctx, page.databaseId, -1);
  await writer.flush();
}

export async function restorePage(ctx: WsContext, pageId: string): Promise<Page> {
  let page = await loadPage(ctx, pageId);
  assertCanEdit(ctx, page);
  if (!page.deletedAt) return page;

  const now = nowIso();
  const writer = new BatchWriter(ctx.db);
  const patch = { deletedAt: null, deletedWithId: null, updatedAt: now, updatedBy: ctx.uid };
  writer.update(pagesCol(ctx.db).doc(page.id), patch);
  for (const d of await loadDescendants(ctx.db, page.id)) {
    if (d.deletedWithId === page.id) writer.update(pagesCol(ctx.db).doc(d.id), patch);
  }
  await writer.flush();
  if (page.databaseId && !page.isTemplate) await bumpRowCount(ctx, page.databaseId, 1);

  // If the old parent is gone or still in the trash, put the page back at the top level.
  const parentPageId = page.parentType === 'page' ? page.parentId : null;
  if (parentPageId) {
    const parentSnap = await pagesCol(ctx.db).doc(parentPageId).get();
    const parent = parentSnap.data() as Page | undefined;
    if (!parent || parent.deletedAt) {
      page = await loadPage(ctx, pageId);
      return movePage(ctx, pageId, page.teamspaceId ? { type: 'teamspace', id: page.teamspaceId } : { type: 'private' });
    }
  }
  return loadPage(ctx, pageId);
}

export async function setArchived(ctx: WsContext, pageId: string, archived: boolean): Promise<void> {
  const page = await loadPage(ctx, pageId);
  assertCanEdit(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'This page is in the trash.', 'trashed');
  if (page.locked) throw new HttpError(423, 'This page is locked.', 'locked');
  const now = nowIso();
  await pagesCol(ctx.db).doc(pageId).update({ archivedAt: archived ? now : null, updatedAt: now, updatedBy: ctx.uid });
}

async function bumpRowCount(ctx: WsContext, databaseId: string, delta: number) {
  await ctx.db
    .collection(COLLECTIONS.databases)
    .doc(databaseId)
    .update({ rowCount: FieldValue.increment(delta) })
    .catch(() => undefined);
}

/**
 * Permanently delete a trashed page, its descendants, databases they host, their views,
 * Yjs snapshots and uploaded files. Also used by the scheduled purge (functions-workspace).
 */
export async function purgePage(ctx: WsContext, pageId: string): Promise<number> {
  const page = await loadPage(ctx, pageId);
  assertFullAccess(ctx, page);
  if (!page.deletedAt) throw new HttpError(409, 'Move the page to the trash first.', 'not_trashed');
  return purgeTree(ctx.db, ctx.admin.adminStorage, page);
}

export async function purgeTree(db: Firestore, storage: Storage, page: Page): Promise<number> {
  return purgePageTree(db, storage.bucket(), page);
}

// ---------------------------------------------------------------------------
// Duplicate
// ---------------------------------------------------------------------------

/**
 * Duplicate a page and everything below it (sub-pages, full-page databases with their
 * rows and views). Content snapshots are copied in Storage. Returns the new root page.
 */
export interface DuplicateOptions {
  /** Where the copy goes (default: next to the original). The caller needs edit access there. */
  parent?: ParentRef;
  /**
   * Save the copy as a workspace template (Phase 4): a workspace-level tree every member can
   * view and the saver fully owns, hidden from the sidebar and search (workspaceTemplates.ts).
   */
  asTemplate?: { description: string };
}

export async function duplicatePage(ctx: WsContext, pageId: string, opts: DuplicateOptions = {}): Promise<Page> {
  const source = await loadPage(ctx, pageId);
  assertCanView(ctx, source);
  if (source.deletedAt) throw new HttpError(409, 'Restore the page before duplicating it.', 'trashed');
  const fromTemplate = !!source.workspaceTemplateId;

  // The copy goes next to the original, so the caller needs edit access to that parent.
  const parent: ParentRef = opts.asTemplate ? { type: 'private' } : opts.parent ? opts.parent : source.databaseId
    ? { type: 'database', id: source.databaseId }
    : source.parentType === 'page' && source.parentId
      ? { type: 'page', id: source.parentId }
      : source.parentType === 'teamspace' && source.teamspaceId
        ? { type: 'teamspace', id: source.teamspaceId }
        : { type: 'private' };
  const placement = await resolvePlacement(ctx, parent);

  // Never copy sub-pages the caller can't view (or anything below them): a copy would hand
  // their content to the caller and, for templates, to every member.
  const allDescendants = (await loadDescendants(ctx.db, source.id)).filter((d) => !d.deletedAt);
  const hidden = new Set(allDescendants.filter((d) => !canView(d, ctx.principals)).map((d) => d.id));
  const descendants = allDescendants.filter((d) => !hidden.has(d.id) && !d.ancestorIds.some((a) => hidden.has(a)));
  const idMap = new Map<string, string>([[source.id, newId()]]);
  for (const d of descendants) idMap.set(d.id, newId());

  // Databases contained in the tree.
  const treeIds = [source.id, ...descendants.map((d) => d.id)];
  const databases: Database[] = [];
  for (let i = 0; i < treeIds.length; i += 30) {
    const snap = await ctx.db.collection(COLLECTIONS.databases).where('containerPageId', 'in', treeIds.slice(i, i + 30)).get();
    snap.docs.forEach((d) => databases.push(d.data() as Database));
  }
  const dbMap = new Map(databases.map((d) => [d.id, newId()] as const));

  const now = nowIso();
  const mapId = (id: string) => idMap.get(id) ?? id;
  const writer = new BatchWriter(ctx.db);

  const isRoot = placement.rootPermissions !== null;
  const templateRoot: Permission[] = [
    { principal: ctx.uid, role: 'full_access' },
    { principal: memberToken(ctx.workspaceId), role: 'can_view' },
  ];
  // A copy placed somewhere new (or made from a template) inherits there instead of carrying
  // the source's grants, like a moved page does.
  const rootExplicit = opts.asTemplate
    ? templateRoot
    : isRoot
      ? placement.rootPermissions!
      : opts.parent || fromTemplate
        ? []
        : source.explicitPermissions || [];
  const rootInherit = !isRoot && (opts.parent || fromTemplate ? true : source.inheritPermissions !== false);
  const rootAcl = aclFields(rootExplicit, rootInherit, placement.parentAcl);
  // "AI excluded" inherited from above the source would be lost once the copy lives elsewhere,
  // so the copy carries it explicitly.
  const aiExcluded = source.aiExcluded === true || (await createAiAccessChecker(ctx.db, null).check(source)) === 'excluded';

  const copyRoot: Page = {
    ...source,
    id: mapId(source.id),
    ydocRef: mapId(source.id),
    title: opts.asTemplate || fromTemplate ? source.title : source.title ? `${source.title} (copy)` : '',
    sortKey: opts.asTemplate ? keyAfter(null) : opts.parent ? keyAfter(await placement.siblingKeys()) : keyBetween(source.sortKey, null),
    teamspaceId: placement.teamspaceId,
    parentType: placement.parentType,
    parentId: placement.parentId,
    databaseId: placement.databaseId,
    ancestorIds: placement.ancestorIds,
    containedDatabaseId: source.containedDatabaseId ? dbMap.get(source.containedDatabaseId) ?? null : null,
    explicitPermissions: rootExplicit,
    inheritPermissions: rootInherit,
    ...rootAcl,
    publicShare: { enabled: false, allowDuplicate: false, indexable: false },
    locked: false,
    archivedAt: null,
    ...(aiExcluded ? { aiExcluded: true } : {}),
    workspaceTemplateId: opts.asTemplate ? mapId(source.id) : null,
    workspaceTemplate: opts.asTemplate ? { description: opts.asTemplate.description, savedBy: ctx.uid, savedAt: now } : null,
    linkedPageIds: source.linkedPageIds || [],
    createdAt: now,
    createdBy: ctx.uid,
    updatedAt: now,
    updatedBy: ctx.uid,
    lastEditedAt: now,
    lastEditedBy: ctx.uid,
  };
  if (source.databaseId && !source.isTemplate) {
    await bumpRowCount(ctx, source.databaseId, 1);
  }
  writer.set(pagesCol(ctx.db).doc(copyRoot.id), copyRoot);

  const aclById = new Map<string, PageAcl>([[copyRoot.id, copyRoot.acl]]);
  descendants.sort((a, b) => a.ancestorIds.length - b.ancestorIds.length);
  for (const d of descendants) {
    const ancestorIds = [...copyRoot.ancestorIds, copyRoot.id, ...d.ancestorIds.slice(d.ancestorIds.indexOf(source.id) + 1).map(mapId)];
    // Copies made into or from a template, or placed somewhere new, inherit from their new
    // parent instead of carrying the source's direct grants (which could reach a guest).
    const resetGrants = !!opts.asTemplate || fromTemplate || !!opts.parent;
    const explicit = resetGrants ? [] : d.explicitPermissions || [];
    const inherit = resetGrants ? true : d.inheritPermissions !== false;
    const acl = computeAcl(explicit, inherit, aclById.get(ancestorIds[ancestorIds.length - 1]) ?? null);
    const copy: Page = {
      ...d,
      explicitPermissions: explicit,
      inheritPermissions: inherit,
      id: mapId(d.id),
      ydocRef: mapId(d.id),
      teamspaceId: copyRoot.teamspaceId,
      parentId: d.parentType === 'database' ? dbMap.get(d.parentId || '') ?? d.parentId : d.parentId ? mapId(d.parentId) : null,
      databaseId: d.databaseId ? dbMap.get(d.databaseId) ?? d.databaseId : null,
      containedDatabaseId: d.containedDatabaseId ? dbMap.get(d.containedDatabaseId) ?? null : null,
      ancestorIds,
      acl,
      ...flattenAcl(acl),
      publicShare: { enabled: false, allowDuplicate: false, indexable: false },
      workspaceTemplateId: opts.asTemplate ? copyRoot.id : null,
      createdAt: now,
      createdBy: ctx.uid,
      updatedAt: now,
      updatedBy: ctx.uid,
    };
    aclById.set(copy.id, acl);
    writer.set(pagesCol(ctx.db).doc(copy.id), copy);
  }

  for (const database of databases) {
    const newDbId = dbMap.get(database.id)!;
    writer.set(ctx.db.collection(COLLECTIONS.databases).doc(newDbId), {
      ...database,
      id: newDbId,
      containerPageId: mapId(database.containerPageId),
      title: database.inline ? database.title : copyRoot.id === mapId(database.containerPageId) ? copyRoot.title : database.title,
      createdAt: now,
      createdBy: ctx.uid,
      updatedAt: now,
      updatedBy: ctx.uid,
    } satisfies Database);
    const views = await ctx.db.collection(COLLECTIONS.views).where('databaseId', '==', database.id).get();
    for (const v of views.docs) {
      const view = v.data() as DatabaseView;
      const newViewId = newId();
      writer.set(ctx.db.collection(COLLECTIONS.views).doc(newViewId), {
        ...view,
        id: newViewId,
        databaseId: newDbId,
        containerPageId: mapId(view.containerPageId),
        createdAt: now,
        createdBy: ctx.uid,
        updatedAt: now,
        updatedBy: ctx.uid,
      } satisfies DatabaseView);
    }
  }
  await writer.flush();

  // Copy content snapshots, pointing inline database blocks and sub-page links at the copies.
  const remap = new Map<string, string>([...idMap.entries(), ...dbMap.entries()]);
  const bucket = ctx.admin.adminStorage.bucket();
  await Promise.all(
    [...idMap.entries()].map(async ([from, to]) => {
      try {
        const { state } = await loadSnapshot(ctx, from);
        if (!state.byteLength) return;
        await bucket.file(ydocSnapshotPath(to)).save(Buffer.from(remapSnapshot(state, remap)), {
          resumable: false,
          contentType: 'application/octet-stream',
        });
      } catch (err) {
        console.error(JSON.stringify({ severity: 'WARNING', scope: 'ws', label: 'duplicate.snapshot', from, message: String(err) }));
      }
    })
  );
  return copyRoot;
}

/** Shape check for a client-supplied row value map, used by createRows / createPage. */
export type RowProperties = Record<string, PropertyValue>;

/**
 * Create one database row on behalf of a non-interactive actor (a form submission).
 * Mirrors createPage's database branch: the row inherits the container's ACL, appends to
 * the manual order, and allocates rowNumber / bumps rowCounter + rowCount atomically.
 * The caller must already have authorised the write (e.g. a published form token, or
 * edit access for an internal form) and validated `properties` against the form.
 * `ctx.uid` becomes createdBy / updatedBy ('form' for public submissions).
 */
export async function createRowAsSystem(
  ctx: WsContext,
  database: Database,
  container: Page,
  input: { title: string; properties: Record<string, unknown>; source: NonNullable<Page['source']> }
): Promise<Page> {
  if (container.id !== database.containerPageId || container.workspaceId !== database.workspaceId) {
    throw new HttpError(404, 'Database not found.', 'not_found');
  }
  if (container.deletedAt) throw new HttpError(409, 'That database is in the trash.', 'trashed');
  if (container.archivedAt) throw new HttpError(409, 'That database is archived.', 'archived');
  const db = ctx.db;
  const placement: Placement = {
    teamspaceId: container.teamspaceId,
    parentType: 'database',
    parentId: database.id,
    databaseId: database.id,
    ancestorIds: [...container.ancestorIds, container.id],
    parentAcl: container.acl,
    rootPermissions: null,
    siblingKeys: () => lastRowKey(db, database.id),
    database,
    containerPage: container,
  };
  const now = nowIso();
  const pageId = newId();
  const page = basePage(ctx, pageId, placement, [], true, now);
  page.title = input.title.trim().slice(0, 2000);
  page.sortKey = keyAfter(await placement.siblingKeys());
  page.properties = sanitizeProperties(database.properties, input.properties);
  page.source = { kind: input.source.kind, id: input.source.id ?? null };
  const dbRef = db.collection(COLLECTIONS.databases).doc(database.id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(dbRef);
    if (!snap.exists) throw new HttpError(404, 'Database not found.', 'not_found');
    const fresh = snap.data() as Database;
    const rowNumber = (fresh.rowCounter || 0) + 1;
    page.rowNumber = rowNumber;
    tx.update(dbRef, { rowCounter: rowNumber, rowCount: (fresh.rowCount || 0) + 1 });
    tx.set(pagesCol(db).doc(pageId), page);
  });
  return page;
}
