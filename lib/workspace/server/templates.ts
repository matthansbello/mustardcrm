import 'server-only';
import type { DocumentReference, Firestore, WriteBatch } from 'firebase-admin/firestore';
import { purgePageTree } from '@/lib/workspace/core/purge';
import { mergeIntoSnapshot } from '@/lib/workspace/core/snapshot';
import { COLLECTIONS, DEFAULT_TIMEZONE, PREVIEW_CHARS } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import { computeAcl, flattenAcl } from '@/lib/workspace/shared/permissions';
import { sanitizeProperties } from '@/lib/workspace/shared/propertyValues';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { keysAfter } from '@/lib/workspace/shared/sortKey';
import { deriveComputed } from '@/lib/workspace/shared/workItems';
import { getTemplate, validateTemplate } from '@/lib/workspace/shared/templates';
import { resolveTemplate, type ResolvedDatabase, type ResolvedRow } from '@/lib/workspace/shared/templates/resolve';
import type { TplNode } from '@/lib/workspace/shared/templates/types';
import { walkTemplate } from '@/lib/workspace/shared/templates/walk';
import { blocksPlainText, blocksToYUpdate, type ResolvedBlock } from '@/lib/workspace/shared/templates/ydoc';
import type { Database, DatabaseView, Page, PageIcon, Workspace } from '@/lib/workspace/shared/types';
import { wsBucket } from './content';
import { HttpError, nowIso, type WsContext } from './context';
import { createPage } from './pages';

/**
 * Install a project template (notionprd.md §8.1) under `parent`:
 *
 *  1. Create the root page, sub-pages and databases through `createPage`, so placement,
 *     permission checks and ACLs are exactly those of pages created by hand.
 *  2. Resolve the definition's local keys to those ids (pure, lib/workspace/shared/templates).
 *  3. Write schemas, views, rows (both sides of two-way relations already filled) and row
 *     templates in batches of at most 450 writes.
 *  4. Store page content as Yjs snapshots.
 *
 * If anything fails after the root page exists, the whole tree is purged (best effort).
 */
export async function installTemplate(ctx: WsContext, templateId: string, parent: ParentRef): Promise<{ rootPageId: string; page: Page }> {
  const def = getTemplate(templateId);
  if (!def) throw new HttpError(404, 'That template doesn’t exist.', 'not_found');
  if (parent.type === 'database') throw new HttpError(400, 'Templates can’t be installed inside a database.', 'bad_request');
  const problems = validateTemplate(def);
  if (problems.length) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'templates.invalid', templateId, problems: problems.slice(0, 20) }));
    throw new HttpError(500, 'This template is broken. Please let an admin know.', 'invalid_template');
  }

  const emoji = (icon: string | undefined): PageIcon | null => (icon ? { type: 'emoji', value: icon } : null);

  // createPage checks the caller may create under `parent` (teamspace membership, edit access…).
  const { page: root } = await createPage(ctx, { parent, kind: 'page', title: def.root.title, icon: emoji(def.root.icon) });
  if (!root) throw new HttpError(500, 'Could not create the template’s page.', 'internal');

  const bucket = wsBucket(ctx);
  try {
    // --- 1. Structure ----------------------------------------------------------------------
    const pages = new Map<string, Page>([[def.root.key, root]]); // page key (or full-page db key) → page
    const pageIds: Record<string, string> = { [def.root.key]: root.id };
    const databaseIds: Record<string, string> = {};
    const containers = new Map<string, Page>(); // db key → page whose ACL its rows inherit
    const created = new Map<string, Database>();
    const defaultViews: string[] = [];

    // Sort keys among each page's children, in definition order (inline databases take none).
    const childKeys = new Map<TplNode, string>();
    for (const { node } of walkTemplate(def)) {
      if (node.kind !== 'page') continue;
      const kids = (node.children ?? []).filter((c) => c.kind === 'page' || !c.inline);
      keysAfter(null, kids.length).forEach((k, i) => childKeys.set(kids[i], k));
    }

    for (const { node, parentKey } of walkTemplate(def)) {
      if (parentKey === null) continue; // the root
      const host = pages.get(parentKey);
      if (!host) throw new Error(`Template parent "${parentKey}" was not created.`);
      if (node.kind === 'page') {
        const { page } = await createPage(ctx, { parent: { type: 'page', id: host.id }, kind: 'page', title: node.title, icon: emoji(node.icon), sortKey: childKeys.get(node) });
        if (!page) throw new Error('createPage returned no page');
        pages.set(node.key, page);
        pageIds[node.key] = page.id;
        continue;
      }
      const res = await createPage(ctx, {
        parent: { type: 'page', id: host.id },
        kind: 'database',
        inline: !!node.inline,
        title: node.title,
        icon: emoji(node.icon),
        ...(node.inline ? {} : { sortKey: childKeys.get(node) }),
      });
      if (!res.database) throw new Error('createPage returned no database');
      databaseIds[node.key] = res.database.id;
      created.set(node.key, res.database);
      if (res.view) defaultViews.push(res.view.id);
      if (res.page) {
        pages.set(node.key, res.page);
        pageIds[node.key] = res.page.id;
        containers.set(node.key, res.page);
      } else {
        containers.set(node.key, host);
      }
    }

    // --- 2. Resolve ---------------------------------------------------------------------------
    const resolved = resolveTemplate(def, {
      pageIds,
      databaseIds,
      uid: ctx.uid,
      now: new Date(),
      timezone: await workspaceTimezone(ctx),
    });

    // --- 3. Firestore writes --------------------------------------------------------------------
    const now = nowIso();
    const writer = new BoundedBatchWriter(ctx.db);
    const audit = { workspaceId: ctx.workspaceId, createdAt: now, createdBy: ctx.uid, updatedAt: now, updatedBy: ctx.uid };
    const contentJobs: { pageId: string; blocks: ResolvedBlock[] }[] = [...resolved.pageContents];

    for (const viewId of defaultViews) writer.delete(ctx.db.collection(COLLECTIONS.views).doc(viewId));

    for (const rdb of resolved.databases) {
      const database = created.get(rdb.key)!;
      const container = containers.get(rdb.key)!;
      writer.update(ctx.db.collection(COLLECTIONS.databases).doc(rdb.id), {
        title: rdb.title,
        description: rdb.description,
        properties: rdb.properties,
        propertyOrder: rdb.propertyOrder,
        titlePropertyId: rdb.titlePropertyId,
        subItems: rdb.subItems,
        dependencies: rdb.dependencies,
        defaultTemplateId: rdb.defaultTemplateId,
        rowCount: rdb.rows.length,
        rowCounter: rdb.rows.length,
        updatedAt: now,
        updatedBy: ctx.uid,
      });
      for (const view of rdb.views) {
        const id = newId();
        const doc: DatabaseView = { ...view, ...audit, id, databaseId: rdb.id, containerPageId: database.containerPageId };
        writer.set(ctx.db.collection(COLLECTIONS.views).doc(id), doc);
      }
      for (const row of [...rdb.rows, ...rdb.templates]) {
        writer.set(ctx.db.collection(COLLECTIONS.pages).doc(row.id), rowPage(ctx, rdb, row, container, now));
        if (row.content.length) contentJobs.push({ pageId: row.id, blocks: row.content });
      }
    }

    // Derived fields for pages that get content (the content route refreshes them on edit).
    for (const job of resolved.pageContents) {
      writer.update(ctx.db.collection(COLLECTIONS.pages).doc(job.pageId), {
        plainTextPreview: blocksPlainText(job.blocks).slice(0, PREVIEW_CHARS),
        linkedPageIds: linkedIds(job.blocks),
      });
    }
    await writer.flush();

    // --- 4. Content snapshots -------------------------------------------------------------------
    await runLimited(contentJobs, 8, (job) => mergeIntoSnapshot(bucket, job.pageId, blocksToYUpdate(job.blocks)));

    const page: Page = { ...root, plainTextPreview: blocksPlainText(resolved.pageContents.find((c) => c.pageId === root.id)?.blocks ?? []).slice(0, PREVIEW_CHARS) };
    return { rootPageId: root.id, page };
  } catch (err) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'templates.install', templateId, rootPageId: root.id, message: err instanceof Error ? err.message : String(err) }));
    await purgePageTree(ctx.db, bucket, root).catch((cleanupErr) =>
      console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'templates.cleanup', rootPageId: root.id, message: String(cleanupErr) }))
    );
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, 'The template could not be installed. Nothing was kept; please try again.', 'install_failed');
  }
}

async function workspaceTimezone(ctx: WsContext): Promise<string> {
  try {
    const snap = await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get();
    const tz = (snap.data() as Workspace | undefined)?.settings?.timezone;
    if (tz) {
      new Intl.DateTimeFormat('en', { timeZone: tz }); // throws on an unknown zone
      return tz;
    }
  } catch {
    // fall through
  }
  return DEFAULT_TIMEZONE;
}

/** A database row (or row template) page, shaped like `createPage`'s rows. */
function rowPage(ctx: WsContext, rdb: ResolvedDatabase, row: ResolvedRow, container: Page, now: string): Page {
  const acl = computeAcl([], true, container.acl);
  const properties = sanitizeProperties(rdb.properties, row.properties);
  const page: Page = {
    id: row.id,
    workspaceId: ctx.workspaceId,
    teamspaceId: container.teamspaceId,
    parentType: 'database',
    parentId: rdb.id,
    ancestorIds: [...container.ancestorIds, container.id],
    sortKey: row.sortKey,
    title: row.title.slice(0, 2000),
    icon: row.icon ? { type: 'emoji', value: row.icon } : null,
    cover: null,
    databaseId: rdb.id,
    properties,
    // Same derivation the row trigger runs (My Tasks, due dates), so sample rows show up at once.
    computed: { ...deriveComputed(rdb, { properties, isTemplate: row.isTemplate }) },
    isDatabaseContainer: false,
    containedDatabaseId: null,
    ydocRef: row.id,
    plainTextPreview: blocksPlainText(row.content).slice(0, PREVIEW_CHARS),
    linkedPageIds: linkedIds(row.content),
    mentionedUserIds: [],
    acl,
    ...flattenAcl(acl),
    explicitPermissions: [],
    inheritPermissions: true,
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
  if (row.isTemplate) {
    page.isTemplate = true;
    page.recurrence = row.recurrence;
  } else if (row.rowNumber !== undefined) {
    page.rowNumber = row.rowNumber;
  }
  return page;
}

function linkedIds(blocks: ResolvedBlock[]): string[] {
  const out = new Set<string>();
  const walk = (list: ResolvedBlock[]) => {
    for (const b of list) {
      if (b.type === 'pageLink') out.add(b.pageId);
      if ('children' in b && b.children) walk(b.children);
    }
  };
  walk(blocks);
  return [...out];
}

/** Sequential batches of at most 450 writes (Firestore's cap is 500). */
class BoundedBatchWriter {
  private batches: WriteBatch[] = [];
  private count = 0;
  constructor(private db: Firestore) {}
  private current(): WriteBatch {
    if (!this.batches.length || this.count >= 450) {
      this.batches.push(this.db.batch());
      this.count = 0;
    }
    this.count++;
    return this.batches[this.batches.length - 1];
  }
  set(ref: DocumentReference, data: object) {
    this.current().set(ref, data);
  }
  update(ref: DocumentReference, data: Record<string, unknown>) {
    this.current().update(ref, data);
  }
  delete(ref: DocumentReference) {
    this.current().delete(ref);
  }
  async flush() {
    for (const batch of this.batches) await batch.commit();
    this.batches = [];
    this.count = 0;
  }
}

async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}
