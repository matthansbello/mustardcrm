'use client';

import React, { useEffect, useState } from 'react';
import { ArrowDownUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { shortId } from '@/lib/workspace/shared/ids';
import { propertyOptions } from '@/lib/workspace/shared/properties';
import {
  defaultOperatorFor,
  filterDepth,
  MAX_FILTER_DEPTH,
  operatorLabel,
  operatorNeedsValue,
  operatorsFor,
  RELATIVE_DATE_VALUES,
  type RelativeDateValue,
} from '@/lib/workspace/shared/query';
import type { FilterCondition, FilterGroup, FilterOperator, PropertyDef, SortSpec } from '@/lib/workspace/shared/types';

type Schema = Record<string, PropertyDef>;

export const emptyGroup = (): FilterGroup => ({ kind: 'group', id: shortId(), conjunction: 'and', children: [] });

export function countConditions(group: FilterGroup | null | undefined): number {
  if (!group) return 0;
  return group.children.reduce((n, c) => n + (c.kind === 'group' ? countConditions(c) : 1), 0);
}

function newCondition(schema: Schema, order: string[]): FilterCondition {
  const prop = schema[order[0]] || Object.values(schema)[0];
  return { kind: 'condition', id: shortId(), propertyId: prop.id, operator: defaultOperatorFor(prop) };
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export function FilterEditor({
  filter,
  schema,
  order,
  onChange,
  readOnly,
}: {
  filter: FilterGroup | null;
  schema: Schema;
  order: string[];
  onChange: (f: FilterGroup | null) => void;
  readOnly?: boolean;
}) {
  const root = filter ?? emptyGroup();
  const commit = (g: FilterGroup) => onChange(g.children.length ? g : null);
  return (
    <div className="w-[min(92vw,560px)] p-2">
      <GroupEditor group={root} depth={1} schema={schema} order={order} onChange={commit} readOnly={readOnly} isRoot />
      {readOnly && <p className="hint px-1">You need edit access to change this view’s filters.</p>}
    </div>
  );
}

function GroupEditor({
  group,
  depth,
  schema,
  order,
  onChange,
  onRemove,
  readOnly,
  isRoot,
}: {
  group: FilterGroup;
  depth: number;
  schema: Schema;
  order: string[];
  onChange: (g: FilterGroup) => void;
  onRemove?: () => void;
  readOnly?: boolean;
  isRoot?: boolean;
}) {
  const setChild = (i: number, child: FilterCondition | FilterGroup | null) => {
    const children = [...group.children];
    if (child) children[i] = child;
    else children.splice(i, 1);
    onChange({ ...group, children });
  };
  const canNest = depth + filterDepth(emptyGroup()) <= MAX_FILTER_DEPTH;

  return (
    <div className={isRoot ? 'space-y-1.5' : 'space-y-1.5 rounded-lg border border-line bg-canvas/40 p-2'}>
      {group.children.length === 0 && <p className="px-1 py-1 text-[13px] text-fg-subtle">No filters yet. Rows that match every filter are shown.</p>}
      {group.children.map((child, i) => (
        <div key={child.id} className="flex items-start gap-1.5">
          <div className="w-[64px] shrink-0 pt-1.5 text-right text-[12px] text-fg-subtle">
            {i === 0 ? (
              'Where'
            ) : i === 1 && !readOnly ? (
              <select
                aria-label="Combine with"
                value={group.conjunction}
                onChange={(e) => onChange({ ...group, conjunction: e.target.value as 'and' | 'or' })}
                className="input h-7 px-1.5 text-[12px]"
              >
                <option value="and">And</option>
                <option value="or">Or</option>
              </select>
            ) : (
              <span className="capitalize">{group.conjunction}</span>
            )}
          </div>
          <div className="min-w-0 flex-1">
            {child.kind === 'group' ? (
              <GroupEditor group={child} depth={depth + 1} schema={schema} order={order} onChange={(g) => setChild(i, g)} onRemove={() => setChild(i, null)} readOnly={readOnly} />
            ) : (
              <ConditionEditor cond={child} schema={schema} order={order} onChange={(c) => setChild(i, c)} onRemove={() => setChild(i, null)} readOnly={readOnly} />
            )}
          </div>
        </div>
      ))}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-1 pl-[70px]">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ ...group, children: [...group.children, newCondition(schema, order)] })}>
            <Plus className="h-3.5 w-3.5" /> Add filter
          </button>
          {canNest && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onChange({ ...group, children: [...group.children, { ...emptyGroup(), children: [newCondition(schema, order)] }] })}
            >
              <Plus className="h-3.5 w-3.5" /> Add filter group
            </button>
          )}
          {onRemove && (
            <button type="button" className="btn btn-ghost btn-sm ml-auto text-rose-300" onClick={onRemove}>
              <Trash2 className="h-3.5 w-3.5" /> Remove group
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ConditionEditor({
  cond,
  schema,
  order,
  onChange,
  onRemove,
  readOnly,
}: {
  cond: FilterCondition;
  schema: Schema;
  order: string[];
  onChange: (c: FilterCondition) => void;
  onRemove: () => void;
  readOnly?: boolean;
}) {
  const prop = schema[cond.propertyId];
  const ops = prop ? operatorsFor(prop) : [];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        aria-label="Property"
        disabled={readOnly}
        value={cond.propertyId}
        onChange={(e) => {
          const next = schema[e.target.value];
          onChange({ ...cond, propertyId: next.id, operator: defaultOperatorFor(next), value: undefined });
        }}
        className="input h-8 w-[140px] text-[13px]"
      >
        {!prop && <option value={cond.propertyId}>Deleted property</option>}
        {order.map((id) => schema[id]).filter(Boolean).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Condition"
        disabled={readOnly || !prop}
        value={cond.operator}
        onChange={(e) => onChange({ ...cond, operator: e.target.value as FilterOperator, value: operatorNeedsValue(e.target.value as FilterOperator) ? cond.value : undefined })}
        className="input h-8 w-[150px] text-[13px]"
      >
        {ops.map((op) => (
          <option key={op} value={op}>
            {operatorLabel(op, prop)}
          </option>
        ))}
      </select>
      {prop && operatorNeedsValue(cond.operator) && <ValueInput cond={cond} prop={prop} onChange={(value) => onChange({ ...cond, value })} readOnly={readOnly} />}
      {!readOnly && (
        <button type="button" aria-label="Remove filter" onClick={onRemove} className="btn btn-ghost btn-icon btn-sm text-fg-subtle">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

const RELATIVE_LABEL: Record<string, string> = {
  today: 'Today',
  tomorrow: 'Tomorrow',
  yesterday: 'Yesterday',
  one_week_ago: 'One week ago',
  one_week_from_now: 'One week from now',
};

function ValueInput({ cond, prop, onChange, readOnly }: { cond: FilterCondition; prop: PropertyDef; onChange: (v: unknown) => void; readOnly?: boolean }) {
  const members = useWorkspaceStore((s) => s.members);
  const [text, setText] = useState(cond.value === undefined || cond.value === null ? '' : String(cond.value));
  useEffect(() => setText(cond.value === undefined || cond.value === null ? '' : String(cond.value)), [cond.propertyId, cond.operator]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounce typed values so each keystroke isn't a Firestore write.
  useEffect(() => {
    const t = setTimeout(() => {
      const current = cond.value === undefined || cond.value === null ? '' : String(cond.value);
      if (text !== current) onChange(text === '' ? undefined : text);
    }, 400);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const cls = 'input h-8 min-w-[120px] flex-1 text-[13px]';

  if (cond.operator === 'status_group_is') {
    return (
      <select disabled={readOnly} value={String(cond.value ?? '')} onChange={(e) => onChange(e.target.value || undefined)} className={cls} aria-label="Value">
        <option value="">Choose…</option>
        <option value="todo">To-do</option>
        <option value="inProgress">In progress</option>
        <option value="complete">Complete</option>
      </select>
    );
  }
  if (cond.operator === 'within_past_days' || cond.operator === 'within_next_days') {
    return (
      <span className="flex items-center gap-1.5">
        <input disabled={readOnly} type="number" min={0} value={text} onChange={(e) => setText(e.target.value)} className="input h-8 w-20 text-[13px]" aria-label="Days" />
        <span className="text-[13px] text-fg-muted">days</span>
      </span>
    );
  }
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      return (
        <select disabled={readOnly} value={String(cond.value ?? '')} onChange={(e) => onChange(e.target.value || undefined)} className={cls} aria-label="Value">
          <option value="">Choose…</option>
          {propertyOptions(prop).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return (
        <select disabled={readOnly} value={String(cond.value ?? '')} onChange={(e) => onChange(e.target.value || undefined)} className={cls} aria-label="Value">
          <option value="">Choose…</option>
          {members.map((m) => (
            <option key={m.uid} value={m.uid}>
              {m.displayName}
            </option>
          ))}
        </select>
      );
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const isRelative = Object.prototype.hasOwnProperty.call(RELATIVE_DATE_VALUES, String(cond.value));
      return (
        <span className="flex flex-1 items-center gap-1.5">
          <select
            disabled={readOnly}
            aria-label="Date"
            value={isRelative ? String(cond.value) : 'exact'}
            onChange={(e) => onChange(e.target.value === 'exact' ? undefined : e.target.value)}
            className="input h-8 w-[150px] text-[13px]"
          >
            {(Object.keys(RELATIVE_DATE_VALUES) as RelativeDateValue[]).map((v) => (
              <option key={v} value={v}>
                {RELATIVE_LABEL[v] || v}
              </option>
            ))}
            <option value="exact">Exact date…</option>
          </select>
          {!isRelative && <input disabled={readOnly} type="date" value={text.slice(0, 10)} onChange={(e) => onChange(e.target.value || undefined)} className={cls} aria-label="Exact date" />}
        </span>
      );
    }
    case 'number':
    case 'unique_id':
      return <input disabled={readOnly} type="number" value={text} onChange={(e) => setText(e.target.value)} className={cls} aria-label="Value" placeholder="Value" />;
    default:
      return <input disabled={readOnly} value={text} onChange={(e) => setText(e.target.value)} className={cls} aria-label="Value" placeholder="Value" />;
  }
}

// ---------------------------------------------------------------------------
// Sorts
// ---------------------------------------------------------------------------

export function SortEditor({
  sorts,
  schema,
  order,
  onChange,
  readOnly,
}: {
  sorts: SortSpec[];
  schema: Schema;
  order: string[];
  onChange: (s: SortSpec[]) => void;
  readOnly?: boolean;
}) {
  const unused = order.filter((id) => schema[id] && !sorts.some((s) => s.propertyId === id));
  return (
    <div className="w-[min(92vw,380px)] space-y-1.5 p-2">
      {sorts.length === 0 && <p className="px-1 py-1 text-[13px] text-fg-subtle">No sorts. Rows keep their manual order.</p>}
      {sorts.map((s, i) => (
        <div key={s.propertyId} className="flex items-center gap-1.5">
          <GripVertical className="h-3.5 w-3.5 text-fg-subtle" />
          <select
            aria-label="Sort by"
            disabled={readOnly}
            value={s.propertyId}
            onChange={(e) => onChange(sorts.map((x, j) => (j === i ? { ...x, propertyId: e.target.value } : x)))}
            className="input h-8 flex-1 text-[13px]"
          >
            {[s.propertyId, ...unused].map((id) => (
              <option key={id} value={id}>
                {schema[id]?.name || 'Deleted property'}
              </option>
            ))}
          </select>
          <select
            aria-label="Direction"
            disabled={readOnly}
            value={s.direction}
            onChange={(e) => onChange(sorts.map((x, j) => (j === i ? { ...x, direction: e.target.value as 'asc' | 'desc' } : x)))}
            className="input h-8 w-[120px] text-[13px]"
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
          {!readOnly && (
            <button type="button" aria-label="Remove sort" onClick={() => onChange(sorts.filter((_, j) => j !== i))} className="btn btn-ghost btn-icon btn-sm text-fg-subtle">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
      {!readOnly && unused.length > 0 && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange([...sorts, { propertyId: unused[0], direction: 'asc' }])}>
          <ArrowDownUp className="h-3.5 w-3.5" /> Add sort
        </button>
      )}
    </div>
  );
}
