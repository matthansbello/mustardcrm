'use client';

import React from 'react';
import { Sparkles, X } from 'lucide-react';
import { useAiTempFilterStore, type AiTempFilter } from '@/lib/workspace/client/aiTempFilter';

/** Shown above a database while a smart-search filter is applied (not saved to the view). */
export function AiTempFilterBanner({ databaseId, filter }: { databaseId: string; filter: AiTempFilter }) {
  const clear = useAiTempFilterStore((s) => s.clear);
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-[13px] text-fg" role="status">
      <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">AI filter:</span> {filter.summary || filter.query}
      </span>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => clear(databaseId)}>
        <X className="h-3.5 w-3.5" /> Clear
      </button>
    </div>
  );
}
