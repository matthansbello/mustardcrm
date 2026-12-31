'use client';

import React from 'react';
import { Sparkles } from 'lucide-react';
import { MenuItem } from '@/components/workspace/ui/Popover';
import { wsApi } from '@/lib/workspace/client/api';
import { aiPageBlock } from '@/lib/workspace/client/aiStatus';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import type { Page } from '@/lib/workspace/shared/types';

/**
 * Page menu: "Exclude from AI" (notionprd.md §9.2). Full access only (the server checks too:
 * aiExcluded isn't client-writable). Inherited by every page below; when a parent already
 * excludes this page the item says so and links nowhere.
 */
export function AiExcludeMenuItem({ page, fullAccess, onDone }: { page: Page; fullAccess: boolean; onDone: () => void }) {
  const pages = useWorkspaceStore((s) => s.pages);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const workspaceAi = useWorkspaceStore((s) => s.workspace?.settings?.aiEnabled !== false);
  if (!workspaceAi) return null;
  const block = aiPageBlock({ ...page, aiExcluded: false }, pages, teamspaces);

  if (block?.reason === 'inherited') {
    const from = block.fromPageId ? pages[block.fromPageId]?.title || 'Untitled' : 'a parent page';
    return (
      <p className="flex items-start gap-2 px-2 py-1.5 text-[12px] text-fg-subtle">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Excluded from AI by “{from}”
      </p>
    );
  }
  if (!fullAccess) {
    return page.aiExcluded ? (
      <p className="flex items-center gap-2 px-2 py-1.5 text-[12px] text-fg-subtle">
        <Sparkles className="h-3.5 w-3.5" /> Excluded from AI
      </p>
    ) : null;
  }

  const toggle = async () => {
    onDone();
    const next = !page.aiExcluded;
    try {
      await wsApi.pageAction(page.id, { action: 'aiExclude', excluded: next });
      useWorkspaceStore.getState().upsertPage({ ...page, aiExcluded: next });
      toast.success(next ? 'AI will no longer read this page or the pages inside it.' : 'AI can use this page again.');
    } catch (err) {
      toast.error(err, 'Could not change the AI setting.');
    }
  };

  return (
    <MenuItem icon={Sparkles} active={!!page.aiExcluded} onClick={() => void toggle()}>
      {page.aiExcluded ? 'Allow AI on this page' : 'Exclude from AI'}
    </MenuItem>
  );
}
