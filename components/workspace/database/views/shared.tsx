'use client';

import React from 'react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { getRowValue, isEmptyValue, type QueryContext, type Schema } from '@/lib/workspace/shared/query';
import type { Database, DatabaseView, Page, PropertyDef, PropertyValue, RowRecord } from '@/lib/workspace/shared/types';
import { PropertyValueView } from '../cells';

/** Props every Phase 3 view receives from DatabaseView. */
export interface ViewProps {
  database: Database;
  view: DatabaseView;
  /** Query schema (rollups replaced by their result type) for reading values. */
  schema: Schema;
  /** Rows after the view's filters, sorts and search. */
  rows: RowRecord[];
  pagesById: Map<string, Page>;
  ctx: QueryContext;
  editable: boolean;
  workspaceId: string;
  onOpenRow: (id: string) => void;
  onNewRow: (initial?: Record<string, PropertyValue>) => void;
}

/** Visible, non-title properties of a view (display definitions from the database). */
export function visibleProps(database: Database, view: DatabaseView, ids: string[] = view.visibleProperties): PropertyDef[] {
  return ids
    .filter((id) => id !== database.titlePropertyId)
    .map((id) => database.properties[id])
    .filter((p): p is PropertyDef => !!p);
}

export function RowTitle({ row, page, className = '' }: { row: RowRecord; page?: Page; className?: string }) {
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      {page?.icon && <PageIcon icon={page.icon} size={14} />}
      <span className="truncate">{row.title || <span className="text-fg-subtle">Untitled</span>}</span>
    </span>
  );
}

/** Non-empty visible property values, stacked (cards). Checkboxes show with their name. */
export function CardProperties({ row, props, ctx, max = 6 }: { row: RowRecord; props: PropertyDef[]; ctx: QueryContext; max?: number }) {
  const shown = props.filter((p) => !isEmptyValue(getRowValue(row, p), p) && !(p.type === 'checkbox' && getRowValue(row, p) !== true)).slice(0, max);
  if (!shown.length) return null;
  return (
    <div className="mt-1.5 space-y-1">
      {shown.map((p) => (
        <div key={p.id} className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-muted">
          <PropertyValueView row={row} prop={p} ctx={ctx} wrap={p.type !== 'text'} />
          {p.type === 'checkbox' && <span className="truncate">{p.name}</span>}
        </div>
      ))}
    </div>
  );
}

export function EmptyViewState({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-line-strong p-8 text-center text-sm text-fg-muted">
      <p>{children}</p>
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}

/** Segmented control (globals: .segmented) for small mode switches. */
export function Segmented<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex items-center gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded-md px-2.5 text-[12px] ${value === o.value ? 'bg-surface-3 text-fg shadow-xs' : 'text-fg-muted hover:text-fg'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
