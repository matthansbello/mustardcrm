'use client';

import React from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowUpRight, Check } from 'lucide-react';
import { useComputedStore } from '@/lib/workspace/client/computedStore';
import { useFormulaResult, useFormulaStore } from '@/lib/workspace/client/formulaStore';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import { formulaValueToPropertyText, isDate, isPage, isPerson, type FormulaValue } from '@/lib/workspace/shared/formula';
import { formatPlainNumber, getRowValue, valueToText, type QueryContext } from '@/lib/workspace/shared/query';
import type { PropertyDef, RowRecord } from '@/lib/workspace/shared/types';
import { PersonChip } from './cells';

/** Small red marker with the error in a tooltip (and for screen readers). */
export function FormulaErrorBadge({ message }: { message: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-[12px] text-rose-300" title={message} role="img" aria-label={`Formula error: ${message}`}>
      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">Error</span>
    </span>
  );
}

function PageChip({ id }: { id: string }) {
  const known = useComputedStore((s) => s.rowTitles[id]);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  return (
    <Link
      href={pageHref(workspaceId, id)}
      onClick={(e) => e.stopPropagation()}
      className="inline-flex max-w-[180px] items-center gap-1 rounded px-1 text-[13px] text-fg underline decoration-line-strong underline-offset-2 hover:bg-surface-3 hover:decoration-fg-subtle"
    >
      <ArrowUpRight className="h-3 w-3 shrink-0 text-fg-subtle" />
      <span className="truncate">{known ? known.title || 'Untitled' : 'No access'}</span>
    </Link>
  );
}

/** Numbers: grouped, no floating-point noise (0.1 + 0.2 → 0.3), up to 6 decimals. */
export function formatFormulaNumber(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (Math.abs(n) >= 1e21 || (n !== 0 && Math.abs(n) < 1e-6)) return String(Number(n.toPrecision(15)));
  return formatPlainNumber(Number(n.toPrecision(15)), 6);
}

/** Rich, read-only rendering of one formula value. */
export function FormulaValueContent({ value, ctx, wrap, nested }: { value: FormulaValue; ctx: Pick<QueryContext, 'timezone'>; wrap?: boolean; nested?: boolean }) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return <span className={`${nested ? '' : 'block w-full text-right'} truncate tabular-nums`}>{formatFormulaNumber(value)}</span>;
  }
  if (typeof value === 'string') return <span className={wrap ? 'whitespace-pre-wrap break-words' : 'truncate'}>{value}</span>;
  if (typeof value === 'boolean') {
    return (
      <span
        role="img"
        aria-label={value ? 'Checked' : 'Not checked'}
        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${value ? 'border-accent bg-accent text-white' : 'border-line-strong'}`}
      >
        {value ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
    );
  }
  if (Array.isArray(value)) {
    const items = value.filter((v) => v !== null && v !== '');
    if (!items.length) return null;
    return (
      <span className={wrap ? 'flex flex-wrap gap-1' : 'flex min-w-0 gap-1 overflow-hidden'}>
        {items.map((v, i) =>
          isPerson(v) || isPage(v) || typeof v === 'boolean' ? (
            <FormulaValueContent key={i} value={v} ctx={ctx} nested />
          ) : (
            <span key={i} className="inline-flex h-5 max-w-full shrink-0 items-center truncate rounded-md border border-line-strong bg-surface-3 px-1.5 text-[12px] text-fg">
              <span className="truncate">{formulaValueToPropertyText(v, { timezone: ctx.timezone })}</span>
            </span>
          )
        )}
      </span>
    );
  }
  if (isDate(value)) return <span className="truncate text-fg-muted">{formulaValueToPropertyText(value, { timezone: ctx.timezone })}</span>;
  if (isPerson(value)) return <PersonChip uid={value.id} />;
  if (isPage(value)) return <PageChip id={value.id} />;
  return null;
}

/**
 * A formula cell: the client-evaluated result from useFormulaStore (filled by
 * useDatabaseData), an error marker with the message in a tooltip, or — before the client
 * has evaluated (e.g. a row shown outside a database view) — the value in row.properties.
 */
export function FormulaValueView({ row, prop, ctx, wrap }: { row: RowRecord; prop: PropertyDef; ctx: QueryContext; wrap?: boolean }) {
  const result = useFormulaResult(prop.id, row.id);
  const problem = useFormulaStore((s) => s.problems[prop.id]);
  if (prop.type === 'formula' && !(prop.expression ?? '').trim()) return <span className="truncate text-[12px] text-fg-subtle">Add a formula</span>;
  if (result) {
    if (!result.ok) return <FormulaErrorBadge message={result.error} />;
    return <FormulaValueContent value={result.value} ctx={ctx} wrap={wrap} />;
  }
  if (problem) return <FormulaErrorBadge message={problem} />;
  const raw = getRowValue(row, prop);
  const text = raw === null || raw === undefined ? '' : valueToText(raw, { id: prop.id, name: prop.name, type: 'text' }, ctx);
  return <span className="truncate">{text}</span>;
}
