'use client';
/** Small, eagerly loaded AI entry points; each opens a code-split dialog via openAiDialog. */
import React from 'react';
import { Sparkles } from 'lucide-react';
import { MenuItem } from '@/components/workspace/ui/Popover';
import { openAiDialog } from '@/lib/workspace/client/aiDialogs';
import { useAiOnPage, useAiStatus } from '@/lib/workspace/client/aiStatus';

/** Database "more" menu: Generate rows from text (editors, AI allowed on the database). */
export function AiGenerateRowsMenuItem({ databaseId, containerPageId, onDone }: { databaseId: string; containerPageId: string | null | undefined; onDone: () => void }) {
  const on = useAiOnPage(containerPageId);
  if (!on) return null;
  return (
    <MenuItem
      icon={Sparkles}
      onClick={() => {
        onDone();
        openAiDialog({ kind: 'rows', databaseId });
      }}
    >
      Generate rows with AI…
    </MenuItem>
  );
}

/** Sidebar: create a database from a description. */
export function AiCreateSidebarButton({ onNavigate }: { onNavigate?: () => void }) {
  const status = useAiStatus();
  if (!status?.available) return null;
  return (
    <button
      type="button"
      onClick={() => {
        onNavigate?.();
        openAiDialog({ kind: 'database' });
      }}
      className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
    >
      <Sparkles className="h-4 w-4" strokeWidth={1.75} />
      Database with AI
    </button>
  );
}
