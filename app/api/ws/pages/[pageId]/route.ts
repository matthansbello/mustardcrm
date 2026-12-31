import { NextResponse } from 'next/server';
import { recordActivity, recordAudit } from '@/lib/workspace/core/records';
import { afterPermissionsChanged, publishPage, recordView, snapshotVersion } from '@/lib/workspace/server/collab';
import { getWsContext, handle, readJson, type WsContext } from '@/lib/workspace/server/context';
import {
  assertCanView,
  assertFullAccess,
  duplicatePage,
  loadPage,
  movePage,
  purgePage,
  restorePage,
  setArchived,
  setPermissions,
  trashPage,
} from '@/lib/workspace/server/pages';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { pageActionSchema } from '@/lib/workspace/shared/schemas';
import type { ActivityKind, AuditAction, Page } from '@/lib/workspace/shared/types';

type Params = { params: Promise<{ pageId: string }> };

/** Audit + Updates feed entries for an action; failures never fail the action itself. */
async function track(ctx: WsContext, page: Pick<Page, 'id' | 'title'>, audit: AuditAction | null, activity: ActivityKind | null, details?: Record<string, unknown>) {
  await Promise.all([
    audit ? recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: audit, targetId: page.id, targetTitle: page.title, details }) : null,
    activity ? recordActivity(ctx.db, { workspaceId: ctx.workspaceId, pageId: page.id, actorId: ctx.uid, kind: activity, diff: details ?? null }) : null,
  ]).catch((err) => console.error('[ws] track', err));
}

/**
 * POST /api/ws/pages/{pageId} with `{ action, ... }`: every page operation that touches
 * server-only fields (ancestry, ACL, trash state, publishing, versions, analytics).
 */
export async function POST(request: Request, { params }: Params) {
  return handle('pages.action', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => pageActionSchema.parse(d));
    switch (input.action) {
      case 'move': {
        const page = await movePage(ctx, pageId, input.parent, input.sortKey);
        await track(ctx, page, 'page.moved', 'moved', { parent: input.parent });
        return NextResponse.json({ page });
      }
      case 'duplicate':
        return NextResponse.json({ page: await duplicatePage(ctx, pageId) }, { status: 201 });
      case 'trash': {
        const before = await loadPage(ctx, pageId);
        await trashPage(ctx, pageId);
        await track(ctx, before, 'page.trashed', 'trashed');
        return NextResponse.json({ ok: true });
      }
      case 'restore': {
        const page = await restorePage(ctx, pageId);
        await track(ctx, page, 'page.restored', 'restored');
        return NextResponse.json({ page });
      }
      case 'archive':
      case 'unarchive': {
        await setArchived(ctx, pageId, input.action === 'archive');
        const page = await loadPage(ctx, pageId);
        await track(ctx, page, input.action === 'archive' ? 'page.archived' : 'page.unarchived', null);
        return NextResponse.json({ ok: true });
      }
      case 'purge': {
        const before = await loadPage(ctx, pageId);
        const deleted = await purgePage(ctx, pageId);
        await track(ctx, before, 'page.purged', null, { deleted });
        return NextResponse.json({ deleted });
      }
      case 'permissions': {
        const before = await loadPage(ctx, pageId);
        const page = await setPermissions(ctx, pageId, input.explicitPermissions, input.inheritPermissions);
        await afterPermissionsChanged(ctx, before, page).catch((err) => console.error('[ws] share side effects', err));
        return NextResponse.json({ page });
      }
      case 'publish':
        return NextResponse.json({ page: await publishPage(ctx, pageId, input.enabled, input.allowDuplicate ?? false) });
      case 'logExport': {
        const page = await loadPage(ctx, pageId);
        assertCanView(ctx, page);
        await track(ctx, page, 'page.exported', null, { format: input.format });
        return NextResponse.json({ ok: true });
      }
      case 'snapshot':
        return NextResponse.json({ version: await snapshotVersion(ctx, pageId, input.label, input.restoringVersionId) }, { status: 201 });
      case 'view':
        await recordView(ctx, pageId);
        return NextResponse.json({ ok: true });
      case 'aiExclude': {
        // Server-only field (firestore.rules): full access, inherited by sub-pages (§9.2).
        const page = await loadPage(ctx, pageId);
        assertFullAccess(ctx, page);
        await ctx.db.collection(COLLECTIONS.pages).doc(pageId).update({ aiExcluded: input.excluded, updatedAt: new Date().toISOString(), updatedBy: ctx.uid });
        await track(ctx, page, 'page.ai_excluded', null, { excluded: input.excluded });
        return NextResponse.json({ page: { ...page, aiExcluded: input.excluded } });
      }
    }
  });
}
