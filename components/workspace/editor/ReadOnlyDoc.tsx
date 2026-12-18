'use client';

import React, { useMemo } from 'react';
import * as Y from 'yjs';
import { withCollaboration } from '@blocknote/core/yjs';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/mantine/style.css';
import { useCreateBlockNote } from '@blocknote/react';
import { YDOC_FRAGMENT } from '@/lib/workspace/shared/config';
import { MUSTARD_THEME } from './theme';
import { workspaceSchema } from './schema';
import { CommentMarkOnly } from './commentMark';

/**
 * Renders a page's Yjs state read-only (version previews, pages published to the web).
 * The document is private to this component: nothing is synced or saved.
 */
export function ReadOnlyDoc({ state, className = '' }: { state: Uint8Array; className?: string }) {
  const doc = useMemo(() => {
    const d = new Y.Doc();
    if (state.byteLength) Y.applyUpdate(d, state);
    return d;
  }, [state]);

  const editor = useCreateBlockNote(
    withCollaboration({
      schema: workspaceSchema,
      extensions: [CommentMarkOnly],
      collaboration: { fragment: doc.getXmlFragment(YDOC_FRAGMENT), user: { name: '', color: '#3b82f6' } },
    }),
    [doc]
  );

  return <BlockNoteView editor={editor} editable={false} theme={MUSTARD_THEME} className={`ws-editor ${className}`} sideMenu={false} formattingToolbar={false} />;
}
