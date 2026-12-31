'use client';
/**
 * Heavy parts of a page, code-split so the first paint of a page doesn't wait for them
 * (notionprd.md §9.3: lazy-load the editor, code-split database views and side panels).
 * BlockNote, Mantine and Yjs rendering live in these chunks only.
 */
import dynamic from 'next/dynamic';

function EditorSkeleton() {
  // Same rough height as an empty editor, so the page doesn't jump when it loads.
  return (
    <div role="status" aria-label="Loading editor" className="min-h-[40vh] px-[54px] pt-2">
      <div className="h-4 w-2/3 animate-pulse rounded bg-surface-2" />
      <div className="mt-3 h-4 w-1/2 animate-pulse rounded bg-surface-2" />
    </div>
  );
}

function BlockSkeleton() {
  return <div role="status" aria-label="Loading" className="h-40 animate-pulse rounded-lg bg-surface/60" />;
}

export const PageEditor = dynamic(() => import('@/components/workspace/editor/PageEditor').then((m) => m.PageEditor), {
  ssr: false,
  loading: EditorSkeleton,
});

export const DatabaseView = dynamic(() => import('@/components/workspace/database/DatabaseView').then((m) => m.DatabaseView), {
  loading: BlockSkeleton,
});

/** Comments / updates / history panel: only loaded when opened. */
export const PageSidePanel = dynamic(() => import('./PageSidePanel').then((m) => m.PageSidePanel), { ssr: false });
