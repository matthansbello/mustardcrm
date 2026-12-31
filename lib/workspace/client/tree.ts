import { compareKeys } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';

export interface TreeNode {
  page: Page;
  children: TreeNode[];
}

// Workspace templates (Phase 4) live in the template gallery, not the sidebar.
const visible = (p: Page) => !p.deletedAt && !p.archivedAt && !p.workspaceTemplateId;

/** Children of `parentId` among visible pages, by sort key. */
export function childrenOf(pages: Record<string, Page>, parentId: string): Page[] {
  return Object.values(pages)
    .filter((p) => visible(p) && p.parentType === 'page' && p.parentId === parentId)
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey));
}

/** Top-level pages of a teamspace. */
export function teamspaceRoots(pages: Record<string, Page>, teamspaceId: string): Page[] {
  return Object.values(pages)
    .filter((p) => visible(p) && p.parentType === 'teamspace' && p.parentId === teamspaceId)
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey));
}

/**
 * The "Private" section: top-level private pages, plus pages shared with the user whose
 * parent they can't see (so nothing they have access to is unreachable).
 */
export function privateRoots(pages: Record<string, Page>, uid: string): Page[] {
  return Object.values(pages)
    .filter((p) => {
      if (!visible(p)) return false;
      if (p.parentType === 'workspace') return p.createdBy === uid || p.acl.owners.includes(uid);
      if (p.parentType === 'page' && p.parentId && !pages[p.parentId]) return true;
      return false;
    })
    .sort((a, b) => compareKeys(a.sortKey, b.sortKey));
}

/** Breadcrumb trail (root → page), using titles of ancestors the user can see. */
export function breadcrumb(pages: Record<string, Page>, page: Page): { id: string; title: string; icon?: Page['icon'] }[] {
  return page.ancestorIds
    .map((id) => pages[id])
    .filter((p): p is Page => !!p)
    .map((p) => ({ id: p.id, title: p.title || 'Untitled', icon: p.icon }));
}

export function hasVisibleChildren(pages: Record<string, Page>, pageId: string): boolean {
  for (const p of Object.values(pages)) if (visible(p) && p.parentType === 'page' && p.parentId === pageId) return true;
  return false;
}

export const pageHref = (workspaceId: string, pageId: string) => `/w/${workspaceId}/p/${pageId}`;
