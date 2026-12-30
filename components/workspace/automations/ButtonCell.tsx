'use client';

import React, { useState } from 'react';
import { Loader2, MousePointerClick } from 'lucide-react';
import { automationsApi } from '@/lib/workspace/client/automationsApi';
import { toast } from '@/lib/workspace/client/toast';
import type { Database, PropertyDef, RowRecord } from '@/lib/workspace/shared/types';

/**
 * Cell for a `button` property: runs the property's actions (and any button_clicked
 * automations for it) on this row, with the clicker's access.
 */
export function ButtonCell({ database, row, property, editable }: { database: Database; row: RowRecord; property: PropertyDef & { type: 'button' }; editable: boolean }) {
  const [busy, setBusy] = useState(false);
  const label = property.label || property.name || 'Run';
  const click = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (busy || !editable) return;
    setBusy(true);
    try {
      const res = await automationsApi.run({ kind: 'property', pageId: row.id, propertyId: property.id });
      if (res.ok) toast.success(`${label}: done.`);
      else toast.error(res.error || `${label} didn’t finish.`);
    } catch (err) {
      toast.error(err, `Could not run ${label}.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={click}
      onDoubleClick={(e) => e.stopPropagation()}
      disabled={!editable || busy}
      title={editable ? label : 'You need edit access to use this button'}
      data-database-id={database.id}
      className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 text-[12px] font-medium text-fg hover:border-line-strong hover:bg-surface-3 disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <MousePointerClick className="h-3 w-3 text-fg-subtle" />}
      <span className="truncate">{label}</span>
    </button>
  );
}
