'use client';

import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Toggle } from '@/components/workspace/automations/Toggle';
import { wsApi } from '@/lib/workspace/client/api';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import type { Teamspace } from '@/lib/workspace/shared/types';

/**
 * Teamspace AI switch (notionprd.md §9.2 guardrails). Off: no AI feature may send content
 * from this teamspace's pages to a model (checked server-side on every call).
 */
export function TeamspaceAiToggle({ teamspace }: { teamspace: Teamspace }) {
  const workspaceAi = useWorkspaceStore((s) => s.workspace?.settings?.aiEnabled !== false);
  const [on, setOn] = useState(teamspace.aiEnabled !== false);
  const [busy, setBusy] = useState(false);

  const change = async (next: boolean) => {
    setBusy(true);
    setOn(next);
    try {
      await wsApi.teamspaceAction(teamspace.id, { action: 'update', aiEnabled: next });
      useWorkspaceStore.setState((s) => ({ teamspaces: s.teamspaces.map((t) => (t.id === teamspace.id ? { ...t, aiEnabled: next } : t)) }));
      toast.success(next ? 'AI turned on for this teamspace.' : 'AI turned off for this teamspace.');
    } catch (err) {
      setOn(!next);
      toast.error(err, 'Could not change the AI setting.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-5 flex items-start gap-3 rounded-lg border border-line p-3">
      <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-fg">AI in this teamspace</p>
        <p className="text-[12px] text-fg-muted">
          {workspaceAi
            ? 'When off, AI features never read or send content from pages in this teamspace.'
            : 'AI is off for the whole workspace (Settings → AI), so this has no effect right now.'}
        </p>
      </div>
      <Toggle checked={on} onChange={(v) => void change(v)} disabled={busy} label="AI in this teamspace" />
    </div>
  );
}
