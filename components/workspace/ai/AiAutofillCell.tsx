'use client';

import React, { useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { aiAutofillApi } from '@/lib/workspace/client/aiAutofillApi';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { useAiStatus } from '@/lib/workspace/client/aiStatus';
import { toast } from '@/lib/workspace/client/toast';
import type { PropertyDef, RowRecord } from '@/lib/workspace/shared/types';

/**
 * Cell of an AI autofill property (notionprd.md §9.2.3). The value renders as its result type
 * (`children`, from cells.tsx); people with edit access get Generate / Regenerate, which runs
 * on the server and charges their AI allowance. The new value arrives through the row listener.
 */
export function AiAutofillCell({
  row,
  prop,
  editable,
  empty,
  children,
}: {
  row: RowRecord;
  prop: PropertyDef & { type: 'ai_autofill' };
  editable: boolean;
  empty: boolean;
  children: React.ReactNode;
}) {
  const status = useAiStatus();
  const [busy, setBusy] = useState(false);
  const canGenerate = editable && !!status?.available;

  const generate = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const { outcomes } = await aiAutofillApi.generate(row.id, [prop.id]);
      const o = outcomes[0];
      if (o?.status === 'empty') toast.show('Nothing to work from yet: fill in the source properties first.');
      else if (o && (o.status === 'blocked' || o.status === 'error')) toast.error(o.message || 'AI autofill failed.');
    } catch (err) {
      toast.error(aiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="group/ai flex min-w-0 flex-1 items-center gap-1">
      <div className="min-w-0 flex-1">{empty ? null : children}</div>
      {canGenerate && (
        <button
          type="button"
          onClick={generate}
          onDoubleClick={(e) => e.stopPropagation()}
          disabled={busy}
          title={empty ? `Generate ${prop.name} with AI` : `Regenerate ${prop.name}`}
          aria-label={empty ? `Generate ${prop.name} with AI` : `Regenerate ${prop.name}`}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 disabled:opacity-60 ${
            empty || busy ? '' : 'opacity-0 group-hover/ai:opacity-100'
          }`}
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
          {empty && !busy && <span>Generate</span>}
        </button>
      )}
    </div>
  );
}
