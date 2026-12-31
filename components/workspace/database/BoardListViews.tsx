'use client';

import React, { useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { ChevronRight, Plus } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { setRowProperty, updatePage } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { OPTION_DOT_CLASS } from '@/lib/workspace/shared/properties';
import {
  CHECKED_GROUP_KEY,
  EMPTY_GROUP_KEY,
  getRowValue,
  groupRows,
  isEmptyValue,
  isGroupable,
  asStringArray,
  type QueryContext,
  type RowGroup,
} from '@/lib/workspace/shared/query';
import { keyBetween } from '@/lib/workspace/shared/sortKey';
import type { Database, DatabaseView, Page, PropertyDef, PropertyValue, RowRecord } from '@/lib/workspace/shared/types';
import { PersonChip, PropertyValueView } from './cells';
import { RowEditors } from './RowEditors';

/** Property a board groups by: the view's choice, else the first status/select/person. */
export function boardGroupProperty(database: Database, view: DatabaseView): PropertyDef | null {
  const chosen = view.groupBy?.propertyId ? database.properties[view.groupBy.propertyId] : null;
  if (chosen && isGroupable(chosen)) return chosen;
  const order = database.propertyOrder.map((id) => database.properties[id]).filter(Boolean);
  return order.find((p) => p.type === 'status') || order.find((p) => p.type === 'select') || order.find((p) => p.type === 'person') || null;
}

/** The value a row gets when it's dropped into `groupKey`. */
function valueForGroup(prop: PropertyDef, groupKey: string, row: RowRecord, fromKey: string | null): PropertyValue {
  if (prop.type === 'checkbox') return groupKey === CHECKED_GROUP_KEY;
  if (groupKey === EMPTY_GROUP_KEY) return prop.type === 'multi_select' || prop.type === 'person' ? [] : null;
  if (prop.type === 'multi_select' || prop.type === 'person') {
    const current = asStringArray(getRowValue(row, prop)).filter((id) => id !== fromKey);
    return current.includes(groupKey) ? current : [...current, groupKey];
  }
  return groupKey;
}

interface CommonProps {
  database: Database;
  view: DatabaseView;
  rows: RowRecord[];
  pagesById: Map<string, Page>;
  ctx: QueryContext;
  editable: boolean;
  onOpenRow: (id: string) => void;
  onNewRow: (initial?: Record<string, PropertyValue>) => void;
}

function cardProps(database: Database, view: DatabaseView): PropertyDef[] {
  return view.visibleProperties
    .filter((id) => id !== database.titlePropertyId)
    .map((id) => database.properties[id])
    .filter((p): p is PropertyDef => !!p);
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

export function BoardView({ database, view, rows, pagesById, ctx, editable, onOpenRow, onNewRow }: CommonProps) {
  const prop = boardGroupProperty(database, view);
  const groups = useMemo(() => (prop ? groupRows(rows, prop, ctx, { hideEmpty: view.groupBy?.hideEmpty, order: view.groupBy?.order }) : []), [rows, prop, ctx, view.groupBy]);
  const shown = cardProps(database, view);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [activeId, setActiveId] = useState<string | null>(null);
  const manualOrder = view.sorts.length === 0;

  if (!prop) {
    return (
      <div className="rounded-lg border border-dashed border-line-strong p-8 text-center text-sm text-fg-muted">
        Boards group cards by a Status, Select, Person or Checkbox property. Add one to this database, then pick it under “Group by”.
      </div>
    );
  }

  const onDragEnd = async (e: DragEndEvent) => {
    setActiveId(null);
    const row = rows.find((r) => r.id === e.active.id);
    const over = e.over?.id ? String(e.over.id) : null;
    if (!row || !over) return;
    // Drop targets are `group:<key>` (column) or `card:<rowId>` (before that card).
    const fromGroup = groups.find((g) => g.rows.some((r) => r.id === row.id));
    let toGroup: RowGroup | undefined;
    let beforeRowId: string | null = null;
    if (over.startsWith('group:')) toGroup = groups.find((g) => `group:${g.key}` === over);
    else {
      beforeRowId = over.slice(5);
      toGroup = groups.find((g) => g.rows.some((r) => r.id === beforeRowId));
    }
    if (!toGroup) return;
    try {
      if (toGroup.key !== fromGroup?.key) {
        await setRowProperty(row.id, prop.id, valueForGroup(prop, toGroup.key, row, fromGroup?.key ?? null));
      }
      if (manualOrder && beforeRowId && beforeRowId !== row.id) {
        const list = toGroup.rows.filter((r) => r.id !== row.id);
        const idx = list.findIndex((r) => r.id === beforeRowId);
        const sortKey = keyBetween(list[idx - 1]?.sortKey ?? null, list[idx]?.sortKey ?? null);
        await updatePage(row.id, { sortKey });
      }
    } catch (err) {
      toast.error(err, 'Could not move the card.');
    }
  };

  const active = activeId ? rows.find((r) => r.id === activeId) : null;

  return (
    <DndContext sensors={sensors} onDragStart={(e) => setActiveId(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
      <div data-board="" className="flex gap-3 overflow-x-auto pb-3">
        {groups.map((g) => (
          <BoardColumn key={g.key} group={g} prop={prop} editable={editable} onNew={() => onNewRow({ [prop.id]: valueForGroup(prop, g.key, { id: '', title: '', properties: {}, createdAt: '', createdBy: '', lastEditedAt: '', lastEditedBy: '', sortKey: '' }, null) })}>
            {g.rows.map((r) => (
              <BoardCard key={r.id} row={r} page={pagesById.get(r.id)} props={shown} ctx={ctx} editable={editable} onOpen={() => onOpenRow(r.id)} dragging={activeId === r.id} />
            ))}
          </BoardColumn>
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {active ? <CardBody row={active} page={pagesById.get(active.id)} props={shown} ctx={ctx} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function GroupHeader({ group, prop }: { group: RowGroup; prop: PropertyDef }) {
  if (prop.type === 'person' && group.key !== EMPTY_GROUP_KEY) return <PersonChip uid={group.key} />;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {group.color && <span className={`h-2 w-2 shrink-0 rounded-full ${OPTION_DOT_CLASS[group.color]}`} />}
      <span className="truncate">{group.label}</span>
    </span>
  );
}

function BoardColumn({ group, prop, editable, onNew, children }: { group: RowGroup; prop: PropertyDef; editable: boolean; onNew: () => void; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `group:${group.key}` });
  return (
    <section ref={setNodeRef} aria-label={group.label} className={`flex w-[272px] shrink-0 flex-col rounded-xl border p-2 transition-colors ${isOver ? 'border-accent/50 bg-accent-soft' : 'border-line bg-surface/60'}`}>
      <header className="mb-2 flex items-center gap-2 px-1 text-[13px] font-medium text-fg">
        <GroupHeader group={group} prop={prop} />
        <span className="text-[12px] font-normal text-fg-subtle">{group.rows.length}</span>
      </header>
      <div className="flex min-h-10 flex-col gap-2">{children}</div>
      {editable && (
        <button type="button" onClick={onNew} className="mt-2 flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-subtle hover:bg-surface-2 hover:text-fg">
          <Plus className="h-3.5 w-3.5" /> New
        </button>
      )}
    </section>
  );
}

function CardBody({ row, page, props, ctx }: { row: RowRecord; page?: Page; props: PropertyDef[]; ctx: QueryContext }) {
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-2.5 text-left shadow-sm">
      <p className="flex items-start gap-1.5 text-sm font-medium text-fg">
        {page?.icon && <PageIcon icon={page.icon} size={15} className="mt-0.5" />}
        <span className="min-w-0 break-words">{row.title || <span className="text-fg-subtle">Untitled</span>}</span>
      </p>
      <div className="mt-1.5 space-y-1 empty:hidden">
        {props
          .filter((p) => !isEmptyValue(getRowValue(row, p), p) && p.type !== 'checkbox')
          .map((p) => (
            <div key={p.id} className="flex min-w-0 text-[12px] text-fg-muted">
              <PropertyValueView row={row} prop={p} ctx={ctx} wrap />
            </div>
          ))}
      </div>
    </div>
  );
}

function BoardCard({ row, page, props, ctx, editable, onOpen, dragging }: { row: RowRecord; page?: Page; props: PropertyDef[]; ctx: QueryContext; editable: boolean; onOpen: () => void; dragging: boolean }) {
  const drag = useDraggable({ id: row.id, disabled: !editable });
  const drop = useDroppable({ id: `card:${row.id}` });
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      {...drag.listeners}
      {...drag.attributes}
      role="button"
      tabIndex={0}
      data-board-card=""
      aria-label={`${row.title || 'Untitled'}: open`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
          return;
        }
        // Arrow keys move between cards: ↑/↓ within a column, ←/→ to the next column.
        const columns = [...(e.currentTarget.closest('[data-board]')?.querySelectorAll('section') ?? [])];
        const col = e.currentTarget.closest('section');
        const ci = col ? columns.indexOf(col) : -1;
        if (ci < 0) return;
        const cardsOf = (c: Element | undefined) => [...(c?.querySelectorAll<HTMLElement>('[data-board-card]') ?? [])];
        const cards = cardsOf(col!);
        const ri = cards.indexOf(e.currentTarget);
        let target: HTMLElement | undefined;
        if (e.key === 'ArrowDown') target = cards[ri + 1];
        else if (e.key === 'ArrowUp') target = cards[ri - 1];
        else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          const next = cardsOf(columns[ci + (e.key === 'ArrowRight' ? 1 : -1)]);
          target = next[Math.min(ri, next.length - 1)];
        } else return;
        e.preventDefault();
        target?.focus();
      }}
      className={`relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${dragging ? 'opacity-30' : 'hover:[&>div]:border-line-strong'}`}
    >
      {drop.isOver && <span className="absolute -top-1.5 left-1 right-1 h-0.5 rounded bg-accent" />}
      <span className="absolute right-1.5 top-1.5 z-10">
        <RowEditors rowId={row.id} compact />
      </span>
      <CardBody row={row} page={page} props={props} ctx={ctx} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export function ListView({ database, view, rows, pagesById, ctx, editable, onOpenRow, onNewRow }: CommonProps) {
  const shown = cardProps(database, view);
  return (
    <div className="rounded-lg border border-line">
      <ul className="divide-y divide-line">
        {rows.map((r) => {
          const page = pagesById.get(r.id);
          return (
            <li key={r.id}>
              <button type="button" onClick={() => onOpenRow(r.id)} className="group flex min-h-10 w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-surface/70">
                <PageIcon icon={page?.icon} size={16} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{r.title || <span className="text-fg-subtle">Untitled</span>}</span>
                <RowEditors rowId={r.id} />
                <span className="hidden min-w-0 max-w-[55%] items-center justify-end gap-3 overflow-hidden sm:flex">
                  {shown
                    .filter((p) => !isEmptyValue(getRowValue(r, p), p))
                    .slice(0, 4)
                    .map((p) => (
                      <span key={p.id} className="flex min-w-0 max-w-[180px] text-[12px] text-fg-muted">
                        <PropertyValueView row={r} prop={p} ctx={ctx} />
                      </span>
                    ))}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-fg-subtle opacity-0 group-hover:opacity-100" />
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-fg-subtle">No rows match this view.</p>}
      {editable && (
        <button type="button" onClick={() => onNewRow()} className="flex h-9 w-full items-center gap-2 border-t border-line px-3 text-sm text-fg-subtle hover:bg-surface/70 hover:text-fg">
          <Plus className="h-3.5 w-3.5" /> New
        </button>
      )}
    </div>
  );
}
