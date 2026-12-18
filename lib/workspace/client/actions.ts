'use client';

import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';
import { wsApi } from './api';
import { setFavorite } from './hooks';
import { useWorkspaceStore } from './store';
import { toast } from './toast';
import { pageHref } from './tree';

type Navigate = (href: string) => void;

/** Create a page (or full-page database) and open it. */
export async function createAndOpen(
  navigate: Navigate,
  parent: ParentRef,
  opts: { kind?: 'page' | 'database'; title?: string; sortKey?: string } = {}
): Promise<Page | null> {
  try {
    const { page } = await wsApi.createPage({ parent, kind: opts.kind ?? 'page', title: opts.title, sortKey: opts.sortKey });
    if (!page) return null;
    useWorkspaceStore.getState().upsertPage(page);
    navigate(pageHref(page.workspaceId, page.id));
    return page;
  } catch (err) {
    toast.error(err, 'Could not create the page.');
    return null;
  }
}

export async function trashWithUndo(page: Pick<Page, 'id' | 'title'>, after?: () => void) {
  try {
    await wsApi.pageAction(page.id, { action: 'trash' });
    after?.();
    toast.show(`Moved “${page.title || 'Untitled'}” to the trash.`, {
      label: 'Undo',
      onClick: () => void wsApi.pageAction(page.id, { action: 'restore' }).catch((e) => toast.error(e)),
    });
  } catch (err) {
    toast.error(err, 'Could not delete the page.');
  }
}

export async function duplicateAndOpen(navigate: Navigate, page: Page) {
  try {
    const res = await wsApi.pageAction<{ page: Page }>(page.id, { action: 'duplicate' });
    useWorkspaceStore.getState().upsertPage(res.page);
    if (!res.page.databaseId) navigate(pageHref(res.page.workspaceId, res.page.id));
    toast.success('Page duplicated.');
  } catch (err) {
    toast.error(err, 'Could not duplicate the page.');
  }
}

export async function copyPageLink(page: Pick<Page, 'id' | 'workspaceId'>, blockId?: string) {
  const url = `${window.location.origin}${pageHref(page.workspaceId, page.id)}${blockId ? `?block=${encodeURIComponent(blockId)}` : ''}`;
  try {
    await navigator.clipboard.writeText(url);
    toast.success('Link copied.');
  } catch {
    toast.show(url);
  }
}

export async function toggleFavorite(page: Pick<Page, 'id' | 'workspaceId'>) {
  const { favorites } = useWorkspaceStore.getState();
  const isFav = favorites.some((f) => f.pageId === page.id);
  try {
    await setFavorite(page.workspaceId, page.id, !isFav, keyAfter(lastKey(favorites)));
  } catch (err) {
    toast.error(err, 'Could not update favorites.');
  }
}

export async function movePage(page: Page, parent: ParentRef, sortKey?: string) {
  try {
    const res = await wsApi.pageAction<{ page: Page }>(page.id, { action: 'move', parent, sortKey });
    useWorkspaceStore.getState().upsertPage(res.page);
    return res.page;
  } catch (err) {
    toast.error(err, 'Could not move the page.');
    return null;
  }
}
