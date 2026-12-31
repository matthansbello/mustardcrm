'use client';

import React, { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ArrowUpRight, Bell, Check, ExternalLink, FileIcon, Loader2, Plus, Trash2, Upload, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Popover } from '@/components/workspace/ui/Popover';
import { AiAutofillCell } from '@/components/workspace/ai/AiAutofillCell';
import { aiAutofillResultDef } from '@/lib/workspace/shared/aiAutofill';
import { FormulaValueView } from './FormulaCell';
import { CrmLinkEditor, CrmLinkValue } from './CrmLinkCell';
import { setRowProperty, updateDatabase, updatePage } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { useComputedStore } from '@/lib/workspace/client/computedStore';
import { pageHref } from '@/lib/workspace/client/tree';
import { uploadPageFile } from '@/lib/workspace/client/upload';
import { shortId } from '@/lib/workspace/shared/ids';
import { nextColor, OPTION_CHIP_CLASS, OPTION_DOT_CLASS, propertyOptions, READONLY_PROPERTY_TYPES } from '@/lib/workspace/shared/properties';
import {
  asDateEnd,
  asDateStart,
  asFiles,
  asNumber,
  asString,
  asStringArray,
  findOption,
  formatDateForDisplay,
  formatNumber,
  getRowValue,
  type QueryContext,
} from '@/lib/workspace/shared/query';
import type { Database, DateValue, PropertyDef, PropertyValue, ReminderSpec, RowRecord, SelectOption } from '@/lib/workspace/shared/types';

// Automation buttons (and the automation engine labels they pull in) load with the first button cell.
const ButtonCell = dynamic(() => import('@/components/workspace/automations/ButtonCell').then((m) => m.ButtonCell), { ssr: false });

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

export function OptionChip({ option }: { option: SelectOption }) {
  return (
    <span className={`inline-flex h-5 max-w-full items-center truncate rounded-md border px-1.5 text-[12px] ${OPTION_CHIP_CLASS[option.color] || OPTION_CHIP_CLASS.default}`}>
      <span className="truncate">{option.name}</span>
    </span>
  );
}

export function StatusChip({ option }: { option: SelectOption }) {
  return (
    <span className={`inline-flex h-5 max-w-full items-center gap-1.5 rounded-full border px-2 text-[12px] ${OPTION_CHIP_CLASS[option.color] || OPTION_CHIP_CLASS.default}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${OPTION_DOT_CLASS[option.color]}`} />
      <span className="truncate">{option.name}</span>
    </span>
  );
}

export function PersonChip({ uid }: { uid: string }) {
  const member = useWorkspaceStore((s) => s.members.find((m) => m.uid === uid));
  const name =
    member?.displayName ||
    (uid.startsWith('automation:') ? 'Automation' : uid === 'form' ? 'Form submission' : uid === 'system' ? 'Recurring task' : 'Former member');
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="-mr-1 origin-left scale-[0.8]">
        <Avatar name={name} email={member?.email} src={member?.photoURL} size="sm" />
      </span>
      <span className="truncate text-[13px]">{name}</span>
    </span>
  );
}

export function formatDateValue(value: unknown, prop: PropertyDef, ctx: QueryContext): string {
  const start = asDateStart(value);
  if (!start) return '';
  const includeTime = prop.type === 'date' ? prop.includeTime : true;
  const end = asDateEnd(value);
  const s = formatDateForDisplay(start, ctx.timezone, includeTime);
  return end ? `${s} → ${formatDateForDisplay(end, ctx.timezone, includeTime)}` : s;
}

/** Read-only rendering of a row's value for a property. */
export function PropertyValueView({ row, prop, ctx, wrap }: { row: RowRecord; prop: PropertyDef; ctx: QueryContext; wrap?: boolean }) {
  const value = getRowValue(row, prop);
  const cls = wrap ? 'flex flex-wrap gap-1' : 'flex min-w-0 gap-1 overflow-hidden';
  switch (prop.type) {
    case 'title':
      return <span className="truncate font-medium text-fg">{row.title || <span className="text-fg-subtle">Untitled</span>}</span>;
    case 'text':
      return <span className={wrap ? 'whitespace-pre-wrap break-words' : 'truncate'}>{asString(value)}</span>;
    case 'number': {
      const n = asNumber(value);
      return <span className="block w-full truncate text-right tabular-nums">{n === null ? '' : formatNumber(n, prop)}</span>;
    }
    case 'unique_id': {
      const n = asNumber(value);
      return <span className="truncate tabular-nums text-fg-muted">{n === null ? '' : `${prop.prefix ? `${prop.prefix}-` : ''}${n}`}</span>;
    }
    case 'select': {
      const opt = findOption(prop, asString(value) ?? '');
      return opt ? <OptionChip option={opt} /> : null;
    }
    case 'status': {
      const opt = findOption(prop, asString(value) ?? '');
      return opt ? <StatusChip option={opt} /> : null;
    }
    case 'multi_select':
      return (
        <span className={cls}>
          {asStringArray(value).map((id) => {
            const opt = findOption(prop, id);
            return opt ? <OptionChip key={id} option={opt} /> : null;
          })}
        </span>
      );
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return (
        <span className={cls}>
          {asStringArray(value).map((uid) => (
            <PersonChip key={uid} uid={uid} />
          ))}
        </span>
      );
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const reminder = prop.type === 'date' && !!value && typeof value === 'object' && !Array.isArray(value) && !!(value as DateValue).reminder;
      return (
        <span className="flex min-w-0 items-center gap-1 text-fg-muted">
          <span className="truncate">{formatDateValue(value, prop, ctx)}</span>
          {reminder && <Bell className="h-3 w-3 shrink-0 text-fg-subtle" aria-label="Has a reminder" />}
        </span>
      );
    }
    case 'checkbox':
      return (
        <span className={`inline-flex h-4 w-4 items-center justify-center rounded border ${value ? 'border-accent bg-accent text-white' : 'border-line-strong'}`}>
          {value ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
        </span>
      );
    case 'url': {
      const s = asString(value);
      return s ? (
        <a
          href={/^https?:\/\//.test(s) ? s : `https://${s}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="truncate text-accent-fg underline-offset-2 hover:underline"
        >
          {s.replace(/^https?:\/\//, '')}
        </a>
      ) : null;
    }
    case 'email': {
      const s = asString(value);
      return s ? (
        <a href={`mailto:${s}`} onClick={(e) => e.stopPropagation()} className="truncate text-accent-fg hover:underline">
          {s}
        </a>
      ) : null;
    }
    case 'phone': {
      const s = asString(value);
      return s ? (
        <a href={`tel:${s}`} onClick={(e) => e.stopPropagation()} className="truncate hover:underline">
          {s}
        </a>
      ) : null;
    }
    case 'relation':
      return <RelationValue ids={asStringArray(value)} cls={cls} />;
    case 'crm_link':
      return <CrmLinkValue prop={prop} value={value} wrap={wrap} />;
    case 'ai_autofill':
      return <PropertyValueView row={row} prop={aiAutofillResultDef(prop)} ctx={ctx} wrap={wrap} />;
    case 'rollup':
      return <RollupValue row={row} prop={prop} ctx={ctx} wrap={wrap} />;
    case 'formula':
      return <FormulaValueView row={row} prop={prop} ctx={ctx} wrap={wrap} />;
    case 'files':
      return (
        <span className={cls}>
          {asFiles(value).map((f) => (
            <a
              key={f.url}
              href={f.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex max-w-[160px] items-center gap-1 rounded border border-line bg-surface-2 px-1.5 text-[12px] hover:border-line-strong"
            >
              <FileIcon className="h-3 w-3 shrink-0" />
              <span className="truncate">{f.name}</span>
            </a>
          ))}
        </span>
      );
    default:
      return <span className="truncate text-fg-subtle">{asString(value)}</span>;
  }
}

/** Related rows as chips linking to their pages. */
function RelationValue({ ids, cls }: { ids: string[]; cls: string }) {
  const titles = useComputedStore((s) => s.rowTitles);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  if (!ids.length) return null;
  return (
    <span className={cls}>
      {ids.map((id) => {
        const known = titles[id];
        return (
          <Link
            key={id}
            href={pageHref(workspaceId, id)}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex max-w-[180px] items-center gap-1 rounded px-1 text-[13px] text-fg underline decoration-line-strong underline-offset-2 hover:bg-surface-3 hover:decoration-fg-subtle"
          >
            <ArrowUpRight className="h-3 w-3 shrink-0 text-fg-subtle" />
            <span className="truncate">{known ? known.title || 'Untitled' : 'No access'}</span>
          </Link>
        );
      })}
    </span>
  );
}

/** A rollup renders as the type of its result (computed into row.properties by useDatabaseData). */
function RollupValue({ row, prop, ctx, wrap }: { row: RowRecord; prop: PropertyDef; ctx: QueryContext; wrap?: boolean }) {
  const def = useComputedStore((s) => s.resultDefs[prop.id]);
  if (prop.type === 'rollup' && (!prop.relationPropertyId || !prop.targetPropertyId)) {
    return <span className="truncate text-[12px] text-fg-subtle">Set up rollup</span>;
  }
  if (!def || def.type === 'rollup') return <span className="truncate text-fg-subtle">{asString(getRowValue(row, prop))}</span>;
  return <PropertyValueView row={row} prop={def} ctx={ctx} wrap={wrap} />;
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

export const isEditableProp = (prop: PropertyDef) => !READONLY_PROPERTY_TYPES.has(prop.type);

/** Persist a new value for one row/property (the title goes to page.title). */
export async function saveValue(row: RowRecord, prop: PropertyDef, value: PropertyValue | undefined) {
  try {
    if (prop.type === 'title') await updatePage(row.id, { title: String(value ?? '').slice(0, 2000) });
    else await setRowProperty(row.id, prop.id, value === null || value === '' ? undefined : value);
  } catch (err) {
    toast.error(err, 'Could not save that change.');
  }
}

/** Add an option to a select / multi-select / status property and return it. */
async function addOption(database: Database, prop: PropertyDef, name: string): Promise<SelectOption | null> {
  if (prop.type !== 'select' && prop.type !== 'multi_select' && prop.type !== 'status') return null;
  const existing = propertyOptions(prop);
  const option: SelectOption = { id: shortId(), name: name.trim().slice(0, 100), color: nextColor(existing) };
  const updated: PropertyDef =
    prop.type === 'status' ? { ...prop, groups: { ...prop.groups, todo: [...prop.groups.todo, option] } } : { ...prop, options: [...prop.options, option] };
  try {
    await updateDatabase(database.id, { properties: { ...database.properties, [prop.id]: updated } });
    return option;
  } catch (err) {
    toast.error(err, 'Could not add the option.');
    return null;
  }
}

interface EditorProps {
  row: RowRecord;
  prop: PropertyDef;
  database: Database;
  workspaceId: string;
  onDone: () => void;
}

/** Popover body that edits one value. Text-like edits save on Enter / blur. */
export function PropertyEditor({ row, prop, database, workspaceId, onDone }: EditorProps) {
  const value = getRowValue(row, prop);
  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return (
        <TextEditor
          initial={prop.type === 'title' ? row.title : asString(value) ?? ''}
          multiline={prop.type === 'text'}
          type={prop.type === 'email' ? 'email' : prop.type === 'url' ? 'url' : prop.type === 'phone' ? 'tel' : 'text'}
          onSave={(v, changed) => {
            if (changed) void saveValue(row, prop, v);
            onDone();
          }}
        />
      );
    case 'number':
      return (
        <TextEditor
          initial={asNumber(value)?.toString() ?? ''}
          type="number"
          onSave={(v, changed) => {
            if (changed) {
              const n = v.trim() === '' ? null : Number(v);
              if (n !== null && !Number.isFinite(n)) return toast.error('Enter a number.');
              void saveValue(row, prop, n);
            }
            onDone();
          }}
        />
      );
    case 'select':
    case 'status':
    case 'multi_select':
      return <OptionsEditor row={row} prop={prop} database={database} onDone={onDone} />;
    case 'person':
      return <PersonEditor row={row} prop={prop} />;
    case 'date':
      return <DateEditor row={row} prop={prop} onDone={onDone} />;
    case 'files':
      return <FilesEditor row={row} prop={prop} workspaceId={workspaceId} />;
    case 'relation':
      return <RelationEditor row={row} prop={prop} />;
    case 'crm_link':
      return <CrmLinkEditor row={row} prop={prop} onSave={(v) => void saveValue(row, prop, v)} />;
    default:
      return <p className="px-2 py-1.5 text-[13px] text-fg-subtle">This value is set automatically.</p>;
  }
}

function TextEditor({
  initial,
  onSave,
  multiline,
  type = 'text',
}: {
  initial: string;
  onSave: (v: string, changed: boolean) => void;
  multiline?: boolean;
  type?: string;
}) {
  const [v, setV] = useState(initial);
  const saved = useRef(false);
  const save = () => {
    if (saved.current) return;
    saved.current = true;
    onSave(v, v !== initial);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (!multiline || !e.shiftKey)) {
      e.preventDefault();
      save();
    }
  };
  return (
    <div className="p-1">
      {multiline ? (
        <textarea autoFocus value={v} onBlur={save} onKeyDown={onKeyDown} rows={4} onChange={(e) => setV(e.target.value)} className="input w-full" />
      ) : (
        <input autoFocus value={v} onBlur={save} onKeyDown={onKeyDown} type={type} onChange={(e) => setV(e.target.value)} className="input w-full" />
      )}
      {multiline && <p className="hint px-1">Enter to save · Shift+Enter for a new line</p>}
    </div>
  );
}

function OptionsEditor({ row, prop, database, onDone }: { row: RowRecord; prop: PropertyDef; database: Database; onDone: () => void }) {
  const [q, setQ] = useState('');
  const multi = prop.type === 'multi_select';
  const [selected, setSelected] = useState<string[]>(() =>
    multi ? asStringArray(getRowValue(row, prop)) : [asString(getRowValue(row, prop))].filter((x): x is string => !!x)
  );
  const options = propertyOptions(prop);
  const needle = q.trim().toLowerCase();
  const filtered = options.filter((o) => o.name.toLowerCase().includes(needle));
  const exact = options.some((o) => o.name.toLowerCase() === needle);

  const choose = (id: string) => {
    const next = multi ? (selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]) : selected[0] === id ? [] : [id];
    setSelected(next);
    void saveValue(row, prop, multi ? next : (next[0] ?? null));
    if (!multi) onDone();
  };

  const create = async () => {
    const opt = await addOption(database, prop, q);
    if (opt) {
      setQ('');
      choose(opt.id);
    }
  };

  const renderOption = (o: SelectOption) => (
    <button key={o.id} type="button" onClick={() => choose(o.id)} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-3">
      {prop.type === 'status' ? <StatusChip option={o} /> : <OptionChip option={o} />}
      {selected.includes(o.id) && <Check className="ml-auto h-3.5 w-3.5 text-accent-fg" />}
    </button>
  );

  const statusGroups =
    prop.type === 'status'
      ? ([
          ['To-do', prop.groups.todo],
          ['In progress', prop.groups.inProgress],
          ['Complete', prop.groups.complete],
        ] as const)
      : null;

  return (
    <div className="w-full">
      <div className="p-1">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (filtered[0] && (exact || !needle)) choose(filtered[0].id);
              else if (needle) void create();
            }
          }}
          placeholder={options.length ? 'Search or create an option…' : 'Type to create an option…'}
          className="input h-8"
        />
      </div>
      {statusGroups
        ? statusGroups.map(([label, opts]) => {
            const shown = opts.filter((o) => filtered.includes(o));
            return shown.length ? (
              <div key={label}>
                <p className="px-2 pb-0.5 pt-1.5 text-[11px] text-fg-subtle">{label}</p>
                {shown.map(renderOption)}
              </div>
            ) : null;
          })
        : filtered.map(renderOption)}
      {needle && !exact && (
        <button type="button" onClick={() => void create()} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg-muted hover:bg-surface-3">
          <Plus className="h-3.5 w-3.5" /> Create <OptionChip option={{ id: 'new', name: q.trim(), color: nextColor(options) }} />
        </button>
      )}
      {!multi && selected.length > 0 && (
        <button type="button" onClick={() => choose(selected[0])} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg-subtle hover:bg-surface-3">
          <X className="h-3.5 w-3.5" /> Clear
        </button>
      )}
    </div>
  );
}

/** Pick related rows from the target database (search, toggle, honours the relation's limit). */
function RelationEditor({ row, prop }: { row: RowRecord; prop: PropertyDef }) {
  const target = useComputedStore((s) => (prop.type === 'relation' ? s.rowsByDatabase[prop.targetDatabaseId] : undefined));
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string[]>(() => asStringArray(getRowValue(row, prop)));
  if (prop.type !== 'relation') return null;
  if (!prop.targetDatabaseId) return <p className="px-2 py-1.5 text-[13px] text-fg-subtle">Choose a database for this relation first.</p>;
  if (!target) return <p className="flex items-center gap-2 px-2 py-1.5 text-[13px] text-fg-subtle"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>;
  if (target.denied) return <p className="px-2 py-1.5 text-[13px] text-fg-subtle">You don’t have access to {target.title}.</p>;
  const limit = prop.limit && prop.limit > 0 ? prop.limit : Infinity;
  const needle = q.trim().toLowerCase();
  const rows = target.rows
    // A row can't relate to itself (self-relations: sub-items, dependencies).
    .filter((r) => r.id !== row.id)
    .filter((r) => !needle || (r.title || 'Untitled').toLowerCase().includes(needle))
    .sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)))
    .slice(0, 100);
  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : limit === 1 ? [id] : selected.length >= limit ? selected : [...selected, id];
    if (next === selected) return toast.error(`This relation is limited to ${limit} page${limit === 1 ? '' : 's'}.`);
    setSelected(next);
    void saveValue(row, prop, next);
  };
  return (
    <div>
      <div className="p-1">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${target.title}…`} aria-label={`Search ${target.title}`} className="input h-8" />
      </div>
      <div className="max-h-72 overflow-y-auto">
        {rows.map((r) => (
          <button key={r.id} type="button" onClick={() => toggle(r.id)} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-3">
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{r.title || 'Untitled'}</span>
            {selected.includes(r.id) && <Check className="h-3.5 w-3.5 text-accent-fg" />}
          </button>
        ))}
        {rows.length === 0 && <p className="px-2 py-2 text-[13px] text-fg-subtle">{needle ? 'No matching pages.' : `${target.title} has no pages yet.`}</p>}
      </div>
      {Number.isFinite(limit) && <p className="border-t border-line px-2 py-1.5 text-[11px] text-fg-subtle">Limit: {limit} page{limit === 1 ? '' : 's'}</p>}
    </div>
  );
}

function PersonEditor({ row, prop }: { row: RowRecord; prop: PropertyDef }) {
  const members = useWorkspaceStore((s) => s.members);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string[]>(() => asStringArray(getRowValue(row, prop)));
  const multiple = prop.type === 'person' ? prop.allowMultiple : true;
  const list = useMemo(() => {
    const needle = q.toLowerCase();
    return members.filter((m) => m.status === 'active' && (m.displayName.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle)));
  }, [members, q]);
  const toggle = (uid: string) => {
    const next = selected.includes(uid) ? selected.filter((u) => u !== uid) : multiple ? [...selected, uid] : [uid];
    setSelected(next);
    void saveValue(row, prop, next);
  };
  return (
    <div>
      <div className="p-1">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people…" className="input h-8" />
      </div>
      {list.map((m) => (
        <button key={m.uid} type="button" onClick={() => toggle(m.uid)} className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-surface-3">
          <Avatar name={m.displayName} email={m.email} src={m.photoURL} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-fg">{m.displayName}</span>
            <span className="block truncate text-[11px] text-fg-subtle">{m.email}</span>
          </span>
          {selected.includes(m.uid) && <Check className="h-3.5 w-3.5 text-accent-fg" />}
        </button>
      ))}
      {list.length === 0 && <p className="px-2 py-2 text-[13px] text-fg-subtle">No matching people.</p>}
    </div>
  );
}

function toInputValue(iso: string | null, withTime: boolean) {
  if (!iso) return '';
  if (!withTime) return iso.slice(0, 10);
  if (iso.length === 10) return `${iso}T09:00`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromInputValue(v: string, withTime: boolean): string | null {
  if (!v) return null;
  return withTime ? new Date(v).toISOString() : v;
}

/** Reminder choices: all-day dates remind at a time of day, timed dates a lead time before. */
const REMINDER_OPTIONS: { key: string; label: string; spec: ReminderSpec | null; timed?: boolean }[] = [
  { key: 'none', label: 'No reminder', spec: null },
  { key: 'day-0900', label: 'On the day (9:00)', spec: { minutesBefore: 0, atTime: '09:00' }, timed: false },
  { key: 'day-1-0900', label: '1 day before (9:00)', spec: { minutesBefore: 1440, atTime: '09:00' }, timed: false },
  { key: 'day-2-0900', label: '2 days before (9:00)', spec: { minutesBefore: 2880, atTime: '09:00' }, timed: false },
  { key: 'week-0900', label: '1 week before (9:00)', spec: { minutesBefore: 10080, atTime: '09:00' }, timed: false },
  { key: 'at', label: 'At time of event', spec: { minutesBefore: 0 }, timed: true },
  { key: 'm15', label: '15 minutes before', spec: { minutesBefore: 15 }, timed: true },
  { key: 'h1', label: '1 hour before', spec: { minutesBefore: 60 }, timed: true },
  { key: 'd1', label: '1 day before', spec: { minutesBefore: 1440 }, timed: true },
];

function reminderKey(value: unknown): string {
  const r = value && typeof value === 'object' && !Array.isArray(value) ? (value as DateValue).reminder : null;
  if (!r) return 'none';
  const match = REMINDER_OPTIONS.find((o) => o.spec && o.spec.minutesBefore === r.minutesBefore && (o.spec.atTime ?? null) === (r.atTime ?? null));
  return match?.key ?? 'none';
}

function DateEditor({ row, prop, onDone }: { row: RowRecord; prop: PropertyDef; onDone: () => void }) {
  const value = getRowValue(row, prop);
  const withTime = prop.type === 'date' && prop.includeTime;
  const [start, setStart] = useState(toInputValue(asDateStart(value), withTime));
  const [end, setEnd] = useState(toInputValue(asDateEnd(value), withTime));
  const [hasEnd, setHasEnd] = useState(!!asDateEnd(value));
  const [reminder, setReminder] = useState<string>(() => reminderKey(value));
  const inputType = withTime ? 'datetime-local' : 'date';

  const commit = (s: string, e: string, withEnd: boolean, remind = reminder) => {
    const startIso = fromInputValue(s, withTime);
    if (!startIso) return void saveValue(row, prop, null);
    const v: DateValue = { start: startIso, end: withEnd ? fromInputValue(e, withTime) : null };
    const spec = REMINDER_OPTIONS.find((o) => o.key === remind)?.spec;
    if (spec) v.reminder = spec;
    void saveValue(row, prop, v);
  };

  return (
    <div className="space-y-2 p-2">
      <input
        autoFocus
        type={inputType}
        value={start}
        onChange={(e) => {
          setStart(e.target.value);
          commit(e.target.value, end, hasEnd);
        }}
        className="input h-8"
        aria-label="Start date"
      />
      {hasEnd && (
        <input
          type={inputType}
          value={end}
          onChange={(e) => {
            setEnd(e.target.value);
            commit(start, e.target.value, true);
          }}
          className="input h-8"
          aria-label="End date"
        />
      )}
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-[13px] text-fg-muted">
          <input
            type="checkbox"
            checked={hasEnd}
            onChange={(e) => {
              setHasEnd(e.target.checked);
              commit(start, end, e.target.checked);
            }}
          />
          End date
        </label>
        <select
          aria-label="Reminder"
          value={reminder}
          disabled={!start}
          onChange={(e) => {
            setReminder(e.target.value);
            commit(start, end, hasEnd, e.target.value);
          }}
          className="input h-7 w-auto max-w-[150px] text-[12px]"
        >
          {REMINDER_OPTIONS.filter((o) => o.timed === undefined || o.timed === withTime).map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-end gap-2">
        <div className="flex gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              void saveValue(row, prop, null);
              onDone();
            }}
          >
            Clear
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onDone}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function FilesEditor({ row, prop, workspaceId }: { row: RowRecord; prop: PropertyDef; workspaceId: string }) {
  const [files, setFiles] = useState(() => asFiles(getRowValue(row, prop)));
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      const added = [];
      for (const f of Array.from(list)) added.push(await uploadPageFile(workspaceId, row.id, f));
      const next = [...files, ...added];
      setFiles(next);
      await saveValue(row, prop, next);
    } catch (err) {
      toast.error(err, 'Upload failed.');
    } finally {
      setBusy(false);
    }
  };
  const isGuest = useWorkspaceStore((s) => s.member?.role === 'guest');
  /** Pick a Drive file and attach it as a link (Drive keeps the file and its sharing). */
  const fromDrive = async () => {
    setBusy(true);
    try {
      const { googleApi, isNotConnected, openGooglePicker, connectGoogle } = await import('@/lib/workspace/client/googleApi');
      try {
        const picked = await openGooglePicker({ kind: 'any', multiple: true, title: 'Attach from Google Drive' });
        let latest = files;
        for (const f of picked) latest = (await googleApi.attachDriveFile(row.id, prop.id, f.id)).files;
        if (picked.length) setFiles(latest);
      } catch (err) {
        if (isNotConnected(err)) {
          if (window.confirm('Connect Google Drive to attach files from it?')) await connectGoogle('drive');
        } else throw err;
      }
    } catch (err) {
      toast.error(err, 'Could not attach the file.');
    } finally {
      setBusy(false);
    }
  };
  const remove = (url: string) => {
    const next = files.filter((f) => f.url !== url);
    setFiles(next);
    void saveValue(row, prop, next);
  };
  return (
    <div className="space-y-1 p-1">
      {files.map((f) => (
        <div key={f.url} className="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-surface-3">
          <FileIcon className="h-3.5 w-3.5 text-fg-subtle" />
          <a href={f.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[13px] text-fg hover:underline">
            {f.name}
          </a>
          <ExternalLink className="h-3 w-3 text-fg-subtle" />
          <button type="button" aria-label={`Remove ${f.name}`} onClick={() => remove(f.url)} className="text-fg-subtle hover:text-rose-300">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <input ref={input} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="btn btn-secondary btn-sm w-full">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload a file
      </button>
      {!isGuest && (
        <button type="button" disabled={busy} onClick={() => void fromDrive()} className="btn btn-ghost btn-sm w-full">
          <ExternalLink className="h-3.5 w-3.5" /> Add from Google Drive
        </button>
      )}
    </div>
  );
}

/**
 * A value that opens its editor in a popover on click (or Enter when focused).
 * Checkboxes toggle in place.
 */
export function EditableValue({
  row,
  prop,
  database,
  ctx,
  workspaceId,
  editable,
  className = '',
  wrap,
  placeholder,
}: {
  row: RowRecord;
  prop: PropertyDef;
  database: Database;
  ctx: QueryContext;
  workspaceId: string;
  editable: boolean;
  className?: string;
  wrap?: boolean;
  placeholder?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const canEdit = editable && isEditableProp(prop);
  const value = getRowValue(row, prop);
  // Formulas always render their own view (errors and "Add a formula" included).
  const empty = prop.type !== 'formula' && (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0));

  if (prop.type === 'ai_autofill') {
    return (
      <div className={`flex min-h-8 min-w-0 items-center px-2 ${className}`}>
        <AiAutofillCell row={row} prop={prop} editable={editable} empty={empty}>
          <PropertyValueView row={row} prop={prop} ctx={ctx} wrap={wrap} />
        </AiAutofillCell>
      </div>
    );
  }

  if (prop.type === 'button') {
    return (
      <div className={`flex min-h-8 items-center px-2 ${className}`}>
        <ButtonCell database={database} row={row} property={prop} editable={editable} />
      </div>
    );
  }

  if (prop.type === 'checkbox') {
    return (
      <button
        type="button"
        disabled={!canEdit}
        aria-pressed={!!value}
        aria-label={prop.name}
        onClick={(e) => {
          e.stopPropagation();
          void saveValue(row, prop, !value);
        }}
        className={`flex h-full min-h-8 items-center px-2 ${className}`}
      >
        <PropertyValueView row={row} prop={prop} ctx={ctx} />
      </button>
    );
  }

  return (
    <>
      <div
        role={canEdit ? 'button' : undefined}
        tabIndex={canEdit ? 0 : -1}
        onClick={(e) => {
          if (!canEdit) return;
          e.stopPropagation();
          setAnchor(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (canEdit && e.key === 'Enter') {
            e.preventDefault();
            setAnchor(e.currentTarget);
          }
        }}
        className={`flex min-h-8 min-w-0 items-center rounded px-2 ${canEdit ? 'cursor-pointer hover:bg-surface-2' : ''} ${className}`}
      >
        {empty && placeholder ? <span className="text-fg-subtle">{placeholder}</span> : <PropertyValueView row={row} prop={prop} ctx={ctx} wrap={wrap} />}
      </div>
      {anchor && (
        <EditorPopover anchor={anchor} onClose={() => setAnchor(null)}>
          <PropertyEditor row={row} prop={prop} database={database} workspaceId={workspaceId} onDone={() => setAnchor(null)} />
        </EditorPopover>
      )}
    </>
  );
}

function EditorPopover({ anchor, onClose, children }: { anchor: HTMLElement; onClose: () => void; children: React.ReactNode }) {
  return (
    <Popover open anchor={anchor} onClose={onClose} width={Math.max(260, Math.min(360, anchor.offsetWidth))}>
      {children}
    </Popover>
  );
}
