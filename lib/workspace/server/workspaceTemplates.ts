import 'server-only';
import { purgePageTree } from '@/lib/workspace/core/purge';
import { recordAudit } from '@/lib/workspace/core/records';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { WorkspaceTemplateSummary } from '@/lib/workspace/shared/importExport';
import { canView, isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Page } from '@/lib/workspace/shared/types';
import { wsBucket } from './content';
import { HttpError, type WsContext } from './context';
import { assertFullAccess, duplicatePage, loadPage } from './pages';

/**
 * Workspace templates (notionprd.md §9.3 "Any page can be saved as a workspace template").
 *
 * A template is a duplicate of the page tree (sub-pages, databases with rows and views,
 * content) placed at workspace level, readable by every member (not guests) and fully owned
 * by whoever saved it. Every page in it carries `workspaceTemplateId` (the root's id), which
 * keeps it out of the sidebar, search and My Tasks; the root also carries
 * `workspaceTemplate` (description, savedBy, savedAt), which the gallery lists.
 *
 * Saving needs **full access** to the page: it shares a copy of the content with the whole
 * workspace, which is a sharing change (the same access Share → invite needs).
 * Using a template needs view access to it and edit access where the copy goes.
 * Deleting: workspace admins, or the person who saved it.
 */

export async function saveAsTemplate(ctx: WsContext, pageId: string, description: string): Promise<Page> {
  if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t save templates.', 'forbidden');
  const page = await loadPage(ctx, pageId);
  assertFullAccess(ctx, page);
  if (page.deletedAt) throw new HttpError(409, 'Restore the page before saving it as a template.', 'trashed');
  if (page.databaseId) throw new HttpError(400, 'Database rows can’t be saved as workspace templates. Use the database’s row templates instead.', 'bad_request');
  if (page.workspaceTemplateId) throw new HttpError(400, 'This page is already a template.', 'bad_request');
  const template = await duplicatePage(ctx, pageId, { asTemplate: { description: description.trim().slice(0, 300) } });
  await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'template.saved', targetId: template.id, targetTitle: template.title, details: { sourcePageId: pageId } }).catch(() => undefined);
  return template;
}

export async function listTemplates(ctx: WsContext): Promise<WorkspaceTemplateSummary[]> {
  // Single-field range on a nested field: served by Firestore's automatic index.
  const snap = await ctx.db.collection(COLLECTIONS.pages).where('workspaceTemplate.savedAt', '>', '').limit(500).get();
  const isAdmin = isWorkspaceAdmin(ctx.member?.role);
  return snap.docs
    .map((d) => d.data() as Page)
    .filter((p) => p.workspaceId === ctx.workspaceId && !p.deletedAt && p.workspaceTemplate && canView(p, ctx.principals))
    .sort((a, b) => (b.workspaceTemplate!.savedAt || '').localeCompare(a.workspaceTemplate!.savedAt || ''))
    .map((p) => ({
      id: p.id,
      title: p.title || 'Untitled',
      icon: p.icon ?? null,
      description: p.workspaceTemplate!.description || '',
      savedBy: p.workspaceTemplate!.savedBy,
      savedAt: p.workspaceTemplate!.savedAt,
      isDatabase: !!p.isDatabaseContainer,
      preview: (p.plainTextPreview || '').slice(0, 200),
      canDelete: isAdmin || p.workspaceTemplate!.savedBy === ctx.uid,
    }));
}

async function loadTemplate(ctx: WsContext, templateId: string): Promise<Page> {
  const page = await loadPage(ctx, templateId);
  if (!page.workspaceTemplate || page.workspaceTemplateId !== page.id || page.deletedAt || !canView(page, ctx.principals)) {
    throw new HttpError(404, 'That template doesn’t exist.', 'not_found');
  }
  return page;
}

export async function useTemplate(ctx: WsContext, templateId: string, parent: ParentRef): Promise<Page> {
  if (parent.type === 'database') throw new HttpError(400, 'Templates can’t be added inside a database.', 'bad_request');
  await loadTemplate(ctx, templateId);
  return duplicatePage(ctx, templateId, { parent });
}

export async function deleteTemplate(ctx: WsContext, templateId: string): Promise<number> {
  const page = await loadTemplate(ctx, templateId);
  if (!isWorkspaceAdmin(ctx.member?.role) && page.workspaceTemplate!.savedBy !== ctx.uid) {
    throw new HttpError(403, 'Only workspace admins and the person who saved it can delete this template.', 'forbidden');
  }
  const deleted = await purgePageTree(ctx.db, wsBucket(ctx), page);
  await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'template.deleted', targetId: page.id, targetTitle: page.title }).catch(() => undefined);
  return deleted;
}
