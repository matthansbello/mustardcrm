'use client';

import React, { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { wsRequest } from '@/lib/workspace/client/api';
import { toast } from '@/lib/workspace/client/toast';

/**
 * Settings → AI (admins): "Rebuild search index" for Ask the workspace. Queues every page for
 * re-embedding (POST /api/ws/admin/ai-index, paged); the background worker does the work.
 * Needed after changing the embedding model, or to backfill pages written before Phase 4.
 */
export function RebuildIndexButton() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!window.confirm('Re-index every page for Ask AI? This uses some of the workspace’s AI budget and runs in the background.')) return;
    setBusy(true);
    try {
      let cursor: string | null = null;
      let total = 0;
      do {
        const res: { queued: number; nextCursor: string | null } = await wsRequest('/api/ws/admin/ai-index', { method: 'POST', body: JSON.stringify({ cursor }) });
        total += res.queued;
        cursor = res.nextCursor;
      } while (cursor);
      toast.success(`Queued ${total} page${total === 1 ? '' : 's'} for indexing. Answers improve over the next minutes.`);
    } catch (err) {
      toast.error(err, 'Couldn’t start the rebuild.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div>
        <p className="text-sm text-fg">Search index for Ask AI</p>
        <p className="text-xs text-fg-subtle">Pages are indexed automatically after edits. Rebuild after changing the embedding model.</p>
      </div>
      <button type="button" className="btn btn-secondary btn-sm shrink-0" disabled={busy} onClick={() => void run()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Rebuild search index
      </button>
    </div>
  );
}
