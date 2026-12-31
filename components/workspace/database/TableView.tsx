'use client';

import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Maximize2, Plus, Trash2 } from 'lucide-react';
import { MenuItem, Popover } from '@/components/workspace/ui/Popover';
import { updateView } from '@/lib/workspace/client/hooks';
import { asStringArray, calculate, calculationsFor, CALCULATION_LABEL, type QueryContext } from '@/lib/workspace/shared/query';
import type { CalculationType, Database, DatabaseView, PropertyDef, RowRecord } from '@/lib/workspace/shared/types';
import { EditableValue, saveValue, isEditableProp } from './cells';
import { AddPropertyMenu, PropertyHeaderMenu, PropertyTypeIcon } from './PropertyMenus';
import { RowEditors } from './RowEditors';
import { markEditing } from '@/lib/workspace/client/presence';
import { useComputedStore } from '@/lib/workspace/client/computedStore';

const ROW_H = 36;
const SELECT_W = 36;
const ADD_W = 44;
const MIN_W = 80;
const defaultWidth = (p: PropertyDef) => (p.type === 'title' ? 280 : p.type === 'checkbox' ? 100 : 180);

interface Props {
  database: Database;
  view: DatabaseView;
  rows: RowRecord[];
  ctx: QueryContext;
  editable: boolean;
  workspaceId: string;
  onOpenRow: (id: string) => void;
  onNewRow: () => void;
  onDeleteRows: (ids: string[]) => void;
}

export function TableView({ database, view, rows, ctx, editable, workspaceId, onOpenRow, onNewRow, onDeleteRows }: Props) {
  const columns = useMemo(() => {
    const ids = [database.titlePropertyId, ...view.visibleProperties.filter((id) => id !== database.titlePropertyId)];
    return ids.map((id) => database.properties[id]).filter((p): p is PropertyDef => !!p);
  }, [database, view.visibleProperties]);

  // Local widths while dragging; persisted on pointer up.
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthOf = useCallback((p: PropertyDef) => widths[p.id] ?? view.propertyWidths?.[p.id] ?? defaultWidth(p), [widths, view.propertyWidths]);
  const template = `${SELECT_W}px ${columns.map((c) => `${widthOf(c)}px`).join(' ')} ${ADD_W}px`;
  const totalWidth = SELECT_W + ADD_W + columns.reduce((n, c) => n + widthOf(c), 0);

  // Sub-items: children sit under their parent (collapsed by default), keeping the view's order.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const display = useMemo(() => nestRows(rows, database.subItems?.parentPropertyId ?? null, expanded), [rows, database.subItems?.parentPropertyId, expanded]);
  const toggleExpanded = (id: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ prop: PropertyDef; anchor: HTMLElement } | null>(null);
  const [addAnchor, setAddAnchor] = useState<HTMLElement | null>(null);

  const startResize = (prop: PropertyDef, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widthOf(prop);
    let latest = startW;
    const move = (ev: PointerEvent) => {
      latest = Math.max(MIN_W, Math.min(800, startW + ev.clientX - startX));
      setWidths((w) => ({ ...w, [prop.id]: latest }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (editable) void updateView(view.id, { propertyWidths: { ...(view.propertyWidths || {}), [prop.id]: latest } }).catch(() => undefined);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // --- Keyboard navigation between cells -------------------------------------
  const gridRef = useRef<HTMLDivElement>(null);
  const focusCell = (r: number, c: number) => {
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"] [tabindex], [data-cell="${r}:${c}"] button, [data-cell="${r}:${c}"]`)?.focus();
  };
  const onGridKey = (e: React.KeyboardEvent) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    if (!cell || (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
    const [r, c] = cell.dataset.cell!.split(':').map(Number);
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dr, dc] = moves[e.key];
      const nr = Math.max(0, Math.min(display.length - 1, r + dr));
      const nc = Math.max(0, Math.min(columns.length - 1, c + dc));
      virtualizer?.scrollToIndex(nr);
      requestAnimationFrame(() => focusCell(nr, nc));
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && editable) {
      const prop = columns[c];
      if (prop && prop.type !== 'title' && isEditableProp(prop)) {
        e.preventDefault();
        if (display[r]) void saveValue(display[r].row, prop, null);
      }
    }
  };

  // --- Virtualisation (only for large tables; small ones render plainly) ---------
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    setScrollMargin(bodyRef.current ? bodyRef.current.getBoundingClientRect().top + window.scrollY : 0);
  }, [display.length]);
  const virtualize = display.length > 100;
  const v = useWindowVirtualizer({ count: display.length, estimateSize: () => ROW_H, overscan: 12, scrollMargin, enabled: virtualize });
  const virtualizer = virtualize ? v : null;
  const items = virtualizer ? virtualizer.getVirtualItems() : display.map((_, index) => ({ index, start: index * ROW_H, key: index }));

  const allSelected = rows.length > 0 && selected.size === rows.length;
  const toggleRow = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="relative">
      {selected.size > 0 && (
        <div className="sticky top-12 z-20 mb-2 flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm shadow-popover lg:top-2">
          <span className="text-fg">{selected.size} selected</span>
          {editable && (
            <button
              type="button"
              className="btn btn-ghost btn-sm text-rose-300"
              onClick={() => {
                onDeleteRows([...selected]);
                setSelected(new Set());
              }}
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-line" role="grid" aria-label={view.name || database.title || 'Table'} aria-rowcount={rows.length + 1} aria-colcount={columns.length + 2} ref={gridRef} onKeyDown={onGridKey}>
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          {/* Header */}
          <div role="row" className="grid border-b border-line bg-surface-2/60 text-[12px] text-fg-muted" style={{ gridTemplateColumns: template }}>
            <div role="columnheader" className="flex items-center justify-center">
              <input
                type="checkbox"
                aria-label="Select all rows"
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))}
                className="opacity-60 hover:opacity-100"
              />
            </div>
            {columns.map((p) => (
              <div key={p.id} role="columnheader" className="group relative flex h-9 min-w-0 items-center border-l border-line">
                <button type="button" onClick={(e) => setMenu({ prop: p, anchor: e.currentTarget })} className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left hover:bg-surface-3">
                  <PropertyTypeIcon type={p.type} />
                  <span className="truncate">{p.name}</span>
                </button>
                <span
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize ${p.name}`}
                  onPointerDown={(e) => startResize(p, e)}
                  className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize opacity-0 group-hover:opacity-100 hover:bg-accent/40"
                />
              </div>
            ))}
            <div role="columnheader" aria-label={editable ? undefined : 'More'} className="flex items-center justify-center border-l border-line">
              {editable && (
                <button type="button" aria-label="Add a property" onClick={(e) => setAddAnchor(e.currentTarget)} className="btn btn-ghost btn-icon btn-sm">
                  <Plus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Body */}
          <div ref={bodyRef} style={{ height: virtualizer ? virtualizer.getTotalSize() : undefined, position: 'relative' }}>
            {items.map((item) => {
              const entry = display[item.index];
              if (!entry) return null;
              const row = entry.row;
              const isSel = selected.has(row.id);
              return (
                <div
                  key={row.id}
                  role="row"
                  aria-rowindex={item.index + 2}
                  className={`group grid border-b border-line text-sm ${isSel ? 'bg-accent-soft' : 'hover:bg-surface/70'}`}
                  onKeyDown={() => editable && markEditing(row.id)}
                  style={{
                    gridTemplateColumns: template,
                    ...(virtualizer ? { position: 'absolute', top: 0, left: 0, right: 0, height: ROW_H, transform: `translateY(${item.start - (virtualizer.options.scrollMargin || 0)}px)` } : {}),
                  }}
                >
                  <div role="gridcell" className="flex items-center justify-center">
                    <input type="checkbox" aria-label={`Select ${row.title || 'Untitled'}`} checked={isSel} onChange={() => toggleRow(row.id)} className={isSel ? '' : 'opacity-0 group-hover:opacity-60'} />
                  </div>
                  {columns.map((p, ci) => (
                    <div
                      key={p.id}
                      role="gridcell"
                      data-cell={`${item.index}:${ci}`}
                      // Focusable for arrow-key navigation; the first cell is the grid's tab
                      // stop for people who can't edit (editable cells are focusable themselves).
                      tabIndex={!editable && item.index === 0 && ci === 0 ? 0 : -1}
                      className={`relative min-w-0 border-l border-line ${p.type === 'title' && database.subItems ? 'flex items-center' : ''}`}
                      style={p.type === 'title' && database.subItems ? { paddingLeft: entry.depth * 18 } : undefined}
                    >
                      {p.type === 'title' && database.subItems && (
                        <button
                          type="button"
                          onClick={() => toggleExpanded(row.id)}
                          disabled={!entry.childCount}
                          aria-expanded={entry.childCount ? expanded.has(row.id) : undefined}
                          aria-label={entry.childCount ? `${expanded.has(row.id) ? 'Hide' : 'Show'} ${entry.childCount} sub-item${entry.childCount === 1 ? '' : 's'}` : undefined}
                          className={`ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-3 ${entry.childCount ? '' : 'invisible'}`}
                        >
                          <ChevronRight className={`h-3.5 w-3.5 transition-transform ${expanded.has(row.id) ? 'rotate-90' : ''}`} />
                        </button>
                      )}
                      <EditableValue row={row} prop={p} database={database} ctx={ctx} workspaceId={workspaceId} editable={editable} className="h-full min-w-0 flex-1 rounded-none" />
                      {p.type === 'title' && (
                        <span className="absolute right-1 top-1/2 -translate-y-1/2 group-hover:hidden">
                          <RowEditors rowId={row.id} compact />
                        </span>
                      )}
                      {p.type === 'title' && (
                        <button
                          type="button"
                          onClick={() => onOpenRow(row.id)}
                          className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center gap-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-fg group-hover:flex"
                        >
                          <Maximize2 className="h-3 w-3" /> Open
                        </button>
                      )}
                    </div>
                  ))}
                  <div role="gridcell" className="border-l border-line" />
                </div>
              );
            })}
          </div>

          {editable && (
            <div role="row">
              <div role="gridcell" aria-colspan={columns.length + 2}>
                <button type="button" onClick={onNewRow} className="flex h-9 w-full items-center gap-2 border-b border-line px-3 text-sm text-fg-subtle hover:bg-surface/70 hover:text-fg">
                  <Plus className="h-3.5 w-3.5" /> New
                </button>
              </div>
            </div>
          )}

          {/* Footer calculations */}
          <div role="row" className="grid text-[12px] text-fg-subtle" style={{ gridTemplateColumns: template }}>
            <div role="gridcell" />
            {columns.map((p) => (
              <CalculationCell key={p.id} prop={p} rows={rows} ctx={ctx} view={view} editable={editable} />
            ))}
            <div role="gridcell" />
          </div>
        </div>
      </div>

      {menu && <PropertyHeaderMenu anchor={menu.anchor} onClose={() => setMenu(null)} database={database} view={view} prop={menu.prop} editable={editable} />}
      {addAnchor && <AddPropertyMenu anchor={addAnchor} onClose={() => setAddAnchor(null)} database={database} view={view} />}
    </div>
  );
}

function CalculationCell({ prop: rawProp, rows, ctx, view, editable }: { prop: PropertyDef; rows: RowRecord[]; ctx: QueryContext; view: DatabaseView; editable: boolean }) {
  // Rollups and formulas calculate as their result type (sum of a number formula, …).
  const resultDef = useComputedStore((s) => (rawProp.type === 'rollup' || rawProp.type === 'formula' ? s.resultDefs[rawProp.id] : undefined));
  const prop = resultDef && resultDef.type !== 'rollup' && resultDef.type !== 'formula' ? resultDef : rawProp;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const calc: CalculationType = view.calculations?.[prop.id] || 'none';
  const result = useMemo(() => (calc === 'none' ? null : calculate(rows, prop, calc, ctx)), [calc, rows, prop, ctx]);
  return (
    <div role="gridcell" className="min-w-0">
      <button
        type="button"
        aria-label={calc === 'none' ? `Calculate ${prop.name}` : undefined}
        disabled={!editable && calc === 'none'}
        onClick={(e) => editable && setAnchor(e.currentTarget)}
        className={`flex h-8 min-w-0 items-center justify-end gap-1 px-2 text-right hover:bg-surface/70 ${calc === 'none' ? 'opacity-0 hover:opacity-100' : ''}`}
      >
        {calc === 'none' ? (
          'Calculate'
        ) : (
          <>
            <span className="truncate uppercase tracking-wide">{CALCULATION_LABEL[calc]}</span>
            <span className="text-fg">{result?.display}</span>
          </>
        )}
      </button>
      <Popover open={!!anchor} anchor={anchor} onClose={() => setAnchor(null)} width={200} side="top">
        {calculationsFor(prop).map((c) => (
          <MenuItem
            key={c}
            active={c === calc}
            onClick={() => {
              setAnchor(null);
              void updateView(view.id, { calculations: { ...(view.calculations || {}), [prop.id]: c } });
            }}
          >
            {c === 'none' ? 'None' : CALCULATION_LABEL[c]}
          </MenuItem>
        ))}
      </Popover>
    </div>
  );
}

interface DisplayRow {
  row: RowRecord;
  depth: number;
  childCount: number;
}

/**
 * Order rows as a tree by the sub-items parent property. Rows whose parent isn't in the view
 * (filtered out, or no parent) are roots. Cycles and very deep chains fall back to roots.
 */
function nestRows(rows: RowRecord[], parentPropertyId: string | null, expanded: Set<string>): DisplayRow[] {
  if (!parentPropertyId) return rows.map((row) => ({ row, depth: 0, childCount: 0 }));
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string, RowRecord[]>();
  const roots: RowRecord[] = [];
  for (const r of rows) {
    const parent = asStringArray(r.properties[parentPropertyId])[0];
    if (parent && parent !== r.id && ids.has(parent)) children.set(parent, [...(children.get(parent) ?? []), r]);
    else roots.push(r);
  }
  const out: DisplayRow[] = [];
  const placed = new Set<string>();
  const walk = (r: RowRecord, depth: number) => {
    if (placed.has(r.id)) return;
    placed.add(r.id);
    const kids = children.get(r.id) ?? [];
    out.push({ row: r, depth, childCount: kids.length });
    if (expanded.has(r.id) && depth < 8) kids.forEach((k) => walk(k, depth + 1));
    else kids.forEach((k) => markPlaced(k));
  };
  // Collapsed descendants count as placed so they don't resurface as roots.
  const markPlaced = (r: RowRecord) => {
    if (placed.has(r.id)) return;
    placed.add(r.id);
    (children.get(r.id) ?? []).forEach(markPlaced);
  };
  roots.forEach((r) => walk(r, 0));
  // Rows caught in a parent cycle have no root: show them at the top level.
  for (const r of rows) if (!placed.has(r.id)) walk(r, 0);
  return out;
}
