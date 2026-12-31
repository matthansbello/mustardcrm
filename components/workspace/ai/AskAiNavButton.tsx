'use client';

import { Sparkles } from 'lucide-react';
import { openAiPanel } from '@/lib/workspace/client/aiPanel';
import { useAiStatus } from '@/lib/workspace/client/aiStatus';

/** Sidebar entry for Ask AI / the workspace agent (hidden when AI isn't available to the caller). */
export function AskAiNavButton() {
  const status = useAiStatus();
  if (!status?.available) return null;
  return (
    <button
      type="button"
      onClick={() => openAiPanel()}
      className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
    >
      <Sparkles className="h-4 w-4" strokeWidth={1.75} />
      Ask AI
      <span className="kbd ml-auto">⌘J</span>
    </button>
  );
}
