'use client';

import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { PageView } from '@/components/workspace/page/PageView';

/** /w/{workspaceId}/p/{pageId}: a page, a full-page database, or a database row. */
export default function WorkspacePage() {
  const { pageId } = useParams<{ pageId: string }>();
  return (
    <Suspense>
      <PageView key={pageId} pageId={pageId} />
    </Suspense>
  );
}
