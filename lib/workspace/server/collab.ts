import 'server-only';
import { FieldValue } from 'firebase-admin/firestore';
import { coreEnvFromProcess, notify, recordActivity, recordAudit, saveVersion } from '@/lib/workspace/core/records';
import { readSnapshot } from '@/lib/workspace/core/snapshot';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { secretToken } from '@/lib/workspace/shared/ids';
import { isGroupPrincipal } from '@/lib/workspace/shared/permissions';
import type { Page, PageIcon, PageVersion, Permission } from '@/lib/workspace/shared/types';
import { wsBucket } from './content';
import { HttpError, nowIso, type WsContext } from './context';
import { assertCanEdit, assertCanView, assertFullAccess, loadPage } from './pages';

// ---------------------------------------------------------------------------
// Publish to web (notionprd.md §4 "Public sharing", §7)
// ---------------------------------------------------------------------------

export async function publishPage(ctx: WsContext, pageId: string, enabled: boolean, allowDuplicate: boolean): Promise<Page> {
  const page = await loadPage(ctx, pageId);
  assertFullAccess(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'Restore the page before publishing it.', 'trashed');
  if (page.databaseId) throw new HttpError(400, 'Publish the database page instead of a single row.', 'bad_request');
  const publicShare = {
    enabled,
    // Keep the token when re-publishing so old links work again; a fresh one on first publish.
    token: page.publicShare?.token || secretToken(),
    allowDuplicate: enabled && allowDuplicate,
    indexable: false as const,
  };
  const now = nowIso();
  await ctx.db.collection(COLLECTIONS.pages).doc(pageId).update({ publicShare, updatedAt: now, updatedBy: ctx.uid });
  await Promise.all([
    recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: enabled ? 'page.published' : 'page.unpublished', targetId: pageId, targetTitle: page.title }),
    recordActivity(ctx.db, { workspaceId: ctx.workspaceId, pageId, actorId: ctx.uid, kind: 'published', diff: { enabled } }),
  ]);
  return { ...page, publicShare };
}

export interface PublicPage {
  id: string;
  rootId: string;
  title: string;
  icon: PageIcon | null;
  cover: Page['cover'] | null;
  lastEditedAt: string;
  allowDuplicate: boolean;
  /** Published sub-pages directly below this page. */
  children: { id: string; title: string; icon: PageIcon | null }[];
  /** Root → this page, within the published tree. */
  path: { id: string; title: string }[];
}

/**
 * May this descendant of a published page be shown publicly? Only pages that still inherit
 * the published page's access (so their audience is at least the publisher's): a page whose
 * owner restricted it, a database row, a database page, or anything trashed or archived is
 * not part of the published tree, and neither is anything below one.
 */
export function publiclyReachable(p: Pick<Page, 'inheritPermissions' | 'deletedAt' | 'archivedAt' | 'databaseId' | 'isDatabaseContainer'>): boolean {
  return p.inheritPermissions !== false && !p.deletedAt && !p.archivedAt && !p.databaseId && !p.isDatabaseContainer;
}

/**
 * Resolve a public token (and optionally a sub-page of the published page). Only the
 * published page and descendants reachable through publiclyReachable() pages are returned.
 */
export async function loadPublicPage(db: WsContext['db'], token: string, subPageId?: string | null): Promise<{ page: Page; meta: PublicPage }> {
  const notPublished = () => new HttpError(404, 'This page isn’t published.', 'not_found');
  if (!/^[A-Za-z0-9]{16,64}$/.test(token)) throw new HttpError(404, 'This link doesn’t exist.', 'not_found');
  if (subPageId && !/^[A-Za-z0-9_-]{1,128}$/.test(subPageId)) throw notPublished();
  const snap = await db.collection(COLLECTIONS.pages).where('publicShare.token', '==', token).limit(1).get();
  const root = snap.docs[0]?.data() as Page | undefined;
  if (!root || !root.publicShare?.enabled || root.deletedAt || root.databaseId) throw notPublished();

  let page = root;
  let pathDocs: Page[] = [];
  if (subPageId && subPageId !== root.id) {
    const sub = (await db.collection(COLLECTIONS.pages).doc(subPageId).get()).data() as Page | undefined;
    if (!sub || sub.workspaceId !== root.workspaceId || !sub.ancestorIds?.includes(root.id)) throw notPublished();
    // Every page between the published root and this one (and this one) must be reachable.
    const between = sub.ancestorIds.slice(sub.ancestorIds.indexOf(root.id) + 1);
    const docs = between.length ? await db.getAll(...between.map((id) => db.collection(COLLECTIONS.pages).doc(id))) : [];
    const chain = docs.map((d) => d.data() as Page | undefined);
    if (chain.some((p) => !p || !publiclyReachable(p)) || !publiclyReachable(sub)) throw notPublished();
    page = sub;
    pathDocs = [root, ...(chain as Page[])];
  }

  const childSnap = await db.collection(COLLECTIONS.pages).where('parentId', '==', page.id).limit(200).get();
  const children = childSnap.docs
    .map((d) => d.data() as Page)
    .filter((c) => c.parentType === 'page' && c.workspaceId === root.workspaceId && publiclyReachable(c))
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map((c) => ({ id: c.id, title: c.title, icon: c.icon ?? null }));

  const path = pathDocs.map((d) => ({ id: d.id, title: d.title || 'Untitled' }));

  return {
    page,
    meta: {
      id: page.id,
      rootId: root.id,
      title: page.title,
      icon: page.icon ?? null,
      cover: page.cover ?? null,
      lastEditedAt: page.lastEditedAt,
      allowDuplicate: !!root.publicShare.allowDuplicate,
      children,
      path,
    },
  };
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Snapshot the current content as a version (manual, or "Before restore"). */
export async function snapshotVersion(ctx: WsContext, pageId: string, label?: string, restoringVersionId?: string): Promise<PageVersion | null> {
  const page = await loadPage(ctx, pageId);
  assertCanEdit(ctx, page);
  if (page.locked) throw new HttpError(423, 'Unlock the page first.', 'locked');
  const { state } = await readSnapshot(wsBucket(ctx), pageId);
  const version = await saveVersion(ctx.db, wsBucket(ctx), { workspaceId: page.workspaceId, pageId, uid: ctx.uid, state, label: label || null });
  if (restoringVersionId) {
    await recordActivity(ctx.db, { workspaceId: page.workspaceId, pageId, actorId: ctx.uid, kind: 'version_restored', diff: { versionId: restoringVersionId } });
  }
  return version;
}

export async function loadVersionState(ctx: WsContext, pageId: string, versionId: string): Promise<Uint8Array> {
  assertCanView(ctx, await loadPage(ctx, pageId));
  const version = (await ctx.db.collection(COLLECTIONS.versions).doc(versionId).get()).data() as PageVersion | undefined;
  if (!version || version.pageId !== pageId) throw new HttpError(404, 'Version not found.', 'not_found');
  const [buf] = await wsBucket(ctx).file(version.storagePath).download();
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------------------
// Page analytics (§7): views and unique viewers, no per-user tracking for guests
// ---------------------------------------------------------------------------

export async function recordView(ctx: WsContext, pageId: string): Promise<void> {
  const page = await loadPage(ctx, pageId);
  assertCanView(ctx, page);
  const statsRef = ctx.db.collection(COLLECTIONS.pageStats).doc(pageId);
  const now = nowIso();
  if (ctx.member?.role === 'guest') {
    await statsRef.set({ pageId, workspaceId: page.workspaceId, views: FieldValue.increment(1), lastViewedAt: now }, { merge: true });
    return;
  }
  const viewerRef = ctx.db.collection(COLLECTIONS.pageViewers).doc(`${pageId}_${ctx.uid}`);
  await ctx.db.runTransaction(async (tx) => {
    const viewer = await tx.get(viewerRef);
    tx.set(statsRef, { pageId, workspaceId: page.workspaceId, views: FieldValue.increment(1), lastViewedAt: now, ...(viewer.exists ? {} : { uniqueViewers: FieldValue.increment(1) }) }, { merge: true });
    if (!viewer.exists) tx.set(viewerRef, { pageId, workspaceId: page.workspaceId, uid: ctx.uid, firstViewedAt: now });
  });
}

// ---------------------------------------------------------------------------
// Sharing side effects
// ---------------------------------------------------------------------------

/** After a permissions change: audit, Updates feed, and notify people who were newly given access. */
export async function afterPermissionsChanged(ctx: WsContext, before: Page, after: Page): Promise<void> {
  const had = new Set(before.explicitPermissions.map((p: Permission) => p.principal));
  const added = after.explicitPermissions.map((p) => p.principal).filter((p) => !had.has(p) && !isGroupPrincipal(p));
  await Promise.all([
    recordAudit(ctx.db, {
      workspaceId: ctx.workspaceId,
      actorId: ctx.uid,
      action: 'page.shared',
      targetId: after.id,
      targetTitle: after.title,
      details: { explicitPermissions: after.explicitPermissions, inheritPermissions: after.inheritPermissions },
    }),
    recordActivity(ctx.db, { workspaceId: ctx.workspaceId, pageId: after.id, actorId: ctx.uid, kind: 'shared', diff: { added } }),
    added.length
      ? notify(coreEnvFromProcess(ctx.db), { workspaceId: ctx.workspaceId, recipientIds: added, type: 'share', actorId: ctx.uid, page: after })
      : null,
  ]);
}
