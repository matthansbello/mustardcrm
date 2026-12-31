'use client';
/**
 * Keeps a read-only copy of the open page for offline reading (PWA, §9.3): saved when the
 * editor is ready, a few seconds after edits, and when the tab is hidden. Saved for the
 * signed-in uid only (lib/workspace/client/offline.ts). Renders nothing.
 */
import { useEffect } from 'react';
import { auth } from '@/lib/firebase/client';
import type { WorkspaceEditor } from '@/components/workspace/editor/schema';
import { saveOfflinePage } from '@/lib/workspace/client/offline';
import type { Page } from '@/lib/workspace/shared/types';

const SAVE_DELAY_MS = 4000;

export function OfflineSnapshot({ page, editor, workspaceId }: { page: Page; editor: WorkspaceEditor | null; workspaceId: string }) {
  const isContainer = !!page.isDatabaseContainer;
  const trashed = !!page.deletedAt;

  useEffect(() => {
    if (trashed) return;
    // Database pages have no editor: keep the title so the page is listed, without rows.
    if (!editor && !isContainer) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      timer = null;
      const uid = auth.currentUser?.uid;
      if (!uid) return;
      let html = '';
      try {
        html = editor ? editor.blocksToHTMLLossy(editor.document) : '';
      } catch {
        return;
      }
      void saveOfflinePage({
        uid,
        pageId: page.id,
        workspaceId,
        title: page.title || 'Untitled',
        emoji: page.icon?.type === 'emoji' ? page.icon.value : null,
        kind: isContainer ? 'database' : page.databaseId ? 'row' : 'page',
        html,
        lastEditedAt: page.lastEditedAt || null,
      }).catch(() => undefined);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_DELAY_MS);
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden' && timer) {
        clearTimeout(timer);
        save();
      }
    };
    // First copy shortly after opening (the document has loaded by then).
    timer = setTimeout(save, 1500);
    const off = editor ? editor.onChange(schedule) : undefined;
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      if (timer) {
        clearTimeout(timer);
        save();
      }
      off?.();
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [editor, isContainer, trashed, page.id, page.title, page.icon, page.databaseId, page.lastEditedAt, workspaceId]);

  return null;
}
