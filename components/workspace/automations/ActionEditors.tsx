'use client';

import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, Plus, Trash2 } from 'lucide-react';
import { FilterEditor } from '@/components/workspace/database/FilterSortEditors';
import { MenuItem, MenuLabel, Popover, usePopover } from '@/components/workspace/ui/Popover';
import { automationsApi } from '@/lib/workspace/client/automationsApi';
import { toast } from '@/lib/workspace/client/toast';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { isWritableProperty, valueKindsFor } from '@/lib/workspace/core/automations/values';
import { propertyOptions } from '@/lib/workspace/shared/properties';
import type { ActionValue, AutomationAction, Database, PropertyDef, PropertyValue } from '@/lib/workspace/shared/types';
import { useChatWebhooks, useEditableDatabases, useTargetDatabase } from './data';
import { ACTION_LABEL, TEMPLATE_HINT, VALUE_KIND_LABEL } from './labels';

type ActionType = AutomationAction['type'];

export const ALL_ACTION_TYPES: ActionType[] = [
  'set_properties',
  'add_page',
  'edit_pages',
  'notify',
  'send_email',
  'google_chat',
  'google_calendar_event',
  'webhook',
  'ai_autofill',
  'duplicate_page',
  'archive_page',
];

/** A new action of `type` with sensible defaults. */
export function newAction(type: ActionType, database: Database | null): AutomationAction {
  switch (type) {
    case 'set_properties':
      return { type, values: {} };
    case 'add_page':
      return { type, databaseId: database?.id || '', title: '', values: {} };
    case 'edit_pages':
      return { type, databaseId: database?.id || '', filter: null, values: {} };
    case 'notify':
      return { type, userIds: [], includePersonPropertyIds: [], message: '{{title}} was updated' };
    case 'send_email':
      return { type, to: [], includePersonPropertyIds: [], subject: 'Update: {{title}}', body: '' };
    case 'google_chat':
      return { type, webhookId: '', message: '{{title}} — {{url}}' };
    case 'google_calendar_event': {
      const date = database ? Object.values(database.properties).find((p) => p.type === 'date') : undefined;
      return { type, calendarId: 'primary', datePropertyId: date?.id || '', titleTemplate: '{{title}}', addMeet: false, attendeePropertyIds: [] };
    }
    case 'webhook':
      return { type, url: '', includeProperties: true };
    case 'ai_autofill':
      return { type, propertyIds: [] };
    case 'duplicate_page':
      return { type };
    case 'archive_page':
      return { type };
  }
}

// ---------------------------------------------------------------------------
// Action list
// ---------------------------------------------------------------------------

export function ActionListEditor({
  actions,
  onChange,
  database,
  allowed = ALL_ACTION_TYPES,
  readOnly,
  showBodyHint,
}: {
  actions: AutomationAction[];
  onChange: (actions: AutomationAction[]) => void;
  /** The database the trigger row lives in (null for button blocks). */
  database: Database | null;
  allowed?: ActionType[];
  readOnly?: boolean;
  /** Mention {{body.field}} (webhook triggers). */
  showBodyHint?: boolean;
}) {
  const menu = usePopover();
  const set = (i: number, a: AutomationAction | null) => {
    const next = [...actions];
    if (a) next[i] = a;
    else next.splice(i, 1);
    onChange(next);
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...actions];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {actions.length === 0 && <p className="text-[13px] text-fg-subtle">No actions yet.</p>}
      {actions.map((action, i) => (
        <div key={i} className="rounded-lg border border-line bg-canvas/40 p-3">
          <div className="mb-2 flex items-center gap-1.5">
            <span className="badge badge-neutral">{i + 1}</span>
            <span className="text-[13px] font-medium text-fg">{ACTION_LABEL[action.type]}</span>
            {!readOnly && (
              <span className="ml-auto flex items-center">
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="btn btn-ghost btn-icon btn-sm text-fg-subtle">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label="Move down" disabled={i === actions.length - 1} onClick={() => move(i, 1)} className="btn btn-ghost btn-icon btn-sm text-fg-subtle">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label="Remove action" onClick={() => set(i, null)} className="btn btn-ghost btn-icon btn-sm text-fg-subtle">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
          </div>
          <fieldset disabled={readOnly} className="min-w-0">
            <ActionEditor action={action} database={database} onChange={(a) => set(i, a)} showBodyHint={showBodyHint} />
          </fieldset>
        </div>
      ))}
      {!readOnly && (
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={menu.toggle}>
            <Plus className="h-3.5 w-3.5" /> Add action
          </button>
          <Popover open={menu.open} anchor={menu.anchor} onClose={menu.close} width={240}>
            <MenuLabel>Then…</MenuLabel>
            {allowed.map((t) => (
              <MenuItem
                key={t}
                onClick={() => {
                  onChange([...actions, newAction(t, database)]);
                  menu.close();
                }}
              >
                {ACTION_LABEL[t]}
              </MenuItem>
            ))}
          </Popover>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One action
// ---------------------------------------------------------------------------

const field = 'input h-8 text-[13px]';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-2">
      <span className="w-[110px] shrink-0 pt-1.5 text-[12px] text-fg-subtle">{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

function PersonPropsPicker({ database, value, onChange }: { database: Database | null; value: string[]; onChange: (ids: string[]) => void }) {
  const props = database ? database.propertyOrder.map((id) => database.properties[id]).filter((p) => p && (p.type === 'person' || p.type === 'created_by')) : [];
  if (!props.length) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
      {props.map((p) => (
        <label key={p.id} className="flex items-center gap-1.5 text-[13px] text-fg-muted">
          <input type="checkbox" checked={value.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
          People in “{p.name}”
        </label>
      ))}
    </div>
  );
}

function MembersPicker({ value, onChange }: { value: string[]; onChange: (uids: string[]) => void }) {
  const members = useWorkspaceStore((s) => s.members);
  const available = members.filter((m) => m.status === 'active' && !value.includes(m.uid));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((uid) => (
        <span key={uid} className="badge badge-blue">
          {members.find((m) => m.uid === uid)?.displayName || 'Former member'}
          <button type="button" aria-label="Remove" onClick={() => onChange(value.filter((x) => x !== uid))} className="text-fg-subtle hover:text-fg">
            ×
          </button>
        </span>
      ))}
      <select aria-label="Add person" value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} className={`${field} w-[180px]`}>
        <option value="">Add a person…</option>
        {available.map((m) => (
          <option key={m.uid} value={m.uid}>
            {m.displayName}
          </option>
        ))}
      </select>
    </div>
  );
}

export function DatabasePicker({ value, onChange, current }: { value: string; onChange: (id: string) => void; current: Database | null }) {
  const options = useEditableDatabases(current);
  return (
    <select aria-label="Database" value={value} onChange={(e) => onChange(e.target.value)} className={field}>
      {!value && <option value="">Choose a database…</option>}
      {value && !options.some((o) => o.databaseId === value) && <option value={value}>Database you can’t edit</option>}
      {options.map((o) => (
        <option key={o.databaseId} value={o.databaseId}>
          {o.databaseId === current?.id ? `${o.title} (this database)` : o.title}
        </option>
      ))}
    </select>
  );
}

function PreviewButton({ databaseId, filter }: { databaseId: string; filter: Parameters<typeof automationsApi.preview>[0]['filter'] }) {
  const [result, setResult] = useState<{ count: number; total: number; pages: { id: string; title: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      setResult(await automationsApi.preview({ databaseId, filter }));
    } catch (err) {
      toast.error(err, 'Could not preview the pages.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <button type="button" className="btn btn-ghost btn-sm" onClick={run} disabled={busy || !databaseId}>
        <Eye className="h-3.5 w-3.5" /> {busy ? 'Checking…' : 'Preview affected pages'}
      </button>
      {result && (
        <div className="rounded-md border border-line bg-surface-2 px-2.5 py-2 text-[12px] text-fg-muted">
          <p className="text-fg">
            {result.count} of {result.total} page{result.total === 1 ? '' : 's'} match right now.
          </p>
          {result.pages.length > 0 && <p className="mt-0.5 truncate">{result.pages.map((p) => p.title || 'Untitled').join(', ')}{result.count > result.pages.length ? '…' : ''}</p>}
        </div>
      )}
    </div>
  );
}

export function ActionEditor({ action, database, onChange, showBodyHint }: { action: AutomationAction; database: Database | null; onChange: (a: AutomationAction) => void; showBodyHint?: boolean }) {
  const hint = showBodyHint ? `${TEMPLATE_HINT} Webhook fields: {{body.field}}.` : TEMPLATE_HINT;
  switch (action.type) {
    case 'set_properties':
      return database ? <ValuesEditor database={database} values={action.values} onChange={(values) => onChange({ ...action, values })} /> : <p className="hint">Needs a database row.</p>;

    case 'add_page':
      return <AddPageEditor action={action} database={database} onChange={onChange} hint={hint} showBodyHint={showBodyHint} />;

    case 'edit_pages':
      return <EditPagesEditor action={action} database={database} onChange={onChange} />;

    case 'notify':
      return (
        <div className="space-y-2">
          <Row label="Notify">
            <MembersPicker value={action.userIds} onChange={(userIds) => onChange({ ...action, userIds })} />
            <PersonPropsPicker database={database} value={action.includePersonPropertyIds || []} onChange={(ids) => onChange({ ...action, includePersonPropertyIds: ids })} />
          </Row>
          <Row label="Message">
            <textarea rows={2} value={action.message} maxLength={1000} onChange={(e) => onChange({ ...action, message: e.target.value })} className="input text-[13px]" />
            <p className="hint">{hint}</p>
          </Row>
        </div>
      );

    case 'send_email':
      return (
        <div className="space-y-2">
          <Row label="To">
            <input
              value={action.to.join(', ')}
              onChange={(e) => onChange({ ...action, to: e.target.value.split(/[,\s]+/).filter(Boolean).slice(0, 20) })}
              placeholder="name@example.com, …"
              className={field}
            />
            <PersonPropsPicker database={database} value={action.includePersonPropertyIds || []} onChange={(ids) => onChange({ ...action, includePersonPropertyIds: ids })} />
          </Row>
          <Row label="Subject">
            <input value={action.subject} maxLength={200} onChange={(e) => onChange({ ...action, subject: e.target.value })} className={field} />
          </Row>
          <Row label="Body">
            <textarea rows={4} value={action.body} maxLength={10_000} onChange={(e) => onChange({ ...action, body: e.target.value })} className="input text-[13px]" />
            <p className="hint">{hint} Emails are sent only when workspace email is turned on.</p>
          </Row>
        </div>
      );

    case 'google_chat':
      return <ChatEditor action={action} onChange={onChange} hint={hint} />;

    case 'google_calendar_event': {
      const dateProps = database ? database.propertyOrder.map((id) => database.properties[id]).filter((p) => p?.type === 'date') : [];
      return (
        <div className="space-y-2">
          <Row label="Calendar">
            <input value={action.calendarId} onChange={(e) => onChange({ ...action, calendarId: e.target.value })} placeholder="primary" className={field} />
            <p className="hint">“primary” is the automation owner’s own calendar, or paste a shared calendar’s ID. Uses the owner’s Google connection.</p>
          </Row>
          <Row label="Date">
            <select value={action.datePropertyId} onChange={(e) => onChange({ ...action, datePropertyId: e.target.value })} className={field}>
              {!action.datePropertyId && <option value="">Choose a date property…</option>}
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Row>
          <Row label="Event title">
            <input value={action.titleTemplate || ''} onChange={(e) => onChange({ ...action, titleTemplate: e.target.value })} className={field} />
          </Row>
          <Row label="Attendees">
            <PersonPropsPicker database={database} value={action.attendeePropertyIds || []} onChange={(ids) => onChange({ ...action, attendeePropertyIds: ids })} />
          </Row>
          <label className="flex items-center gap-2 pl-0 text-[13px] text-fg-muted sm:pl-[118px]">
            <input type="checkbox" checked={!!action.addMeet} onChange={(e) => onChange({ ...action, addMeet: e.target.checked })} /> Add a Google Meet link
          </label>
        </div>
      );
    }

    case 'webhook':
      return (
        <div className="space-y-2">
          <Row label="URL">
            <input value={action.url} onChange={(e) => onChange({ ...action, url: e.target.value.trim() })} placeholder="https://hooks.example.com/…" className={field} />
            <p className="hint">POSTs JSON with the page’s id, title and link. https only; private addresses are refused.</p>
          </Row>
          <label className="flex items-center gap-2 text-[13px] text-fg-muted sm:pl-[118px]">
            <input type="checkbox" checked={action.includeProperties} onChange={(e) => onChange({ ...action, includeProperties: e.target.checked })} /> Include the page’s properties
          </label>
        </div>
      );

    case 'ai_autofill': {
      const props = database ? database.propertyOrder.map((id) => database.properties[id]).filter((p) => p && ['text', 'select', 'multi_select', 'number'].includes(p.type)) : [];
      return (
        <div className="space-y-2">
          <Row label="Fill in">
            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
              {props.map((p) => (
                <label key={p.id} className="flex items-center gap-1.5 text-[13px] text-fg-muted">
                  <input
                    type="checkbox"
                    checked={action.propertyIds.includes(p.id)}
                    onChange={(e) => onChange({ ...action, propertyIds: e.target.checked ? [...action.propertyIds, p.id] : action.propertyIds.filter((x) => x !== p.id) })}
                  />
                  {p.name}
                </label>
              ))}
            </div>
          </Row>
          <p className="hint">AI autofill arrives in Phase 4; until then this step fails with a clear message.</p>
        </div>
      );
    }

    case 'duplicate_page':
      return <p className="text-[13px] text-fg-muted">Makes a copy of the page (properties and content) in the same database.</p>;

    case 'archive_page':
      return <p className="text-[13px] text-fg-muted">Moves the page to the archive. It disappears from views but can be restored.</p>;
  }
}

function ChatEditor({ action, onChange, hint }: { action: Extract<AutomationAction, { type: 'google_chat' }>; onChange: (a: AutomationAction) => void; hint: string }) {
  const hooks = useChatWebhooks();
  return (
    <div className="space-y-2">
      <Row label="Space">
        <select value={action.webhookId} onChange={(e) => onChange({ ...action, webhookId: e.target.value })} className={field}>
          <option value="">{hooks.length ? 'Choose a Google Chat space…' : 'No Google Chat spaces set up yet'}</option>
          {hooks.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Message">
        <textarea rows={2} value={action.message} maxLength={4000} onChange={(e) => onChange({ ...action, message: e.target.value })} className="input text-[13px]" />
        <p className="hint">{hint}</p>
      </Row>
    </div>
  );
}

function AddPageEditor({
  action,
  database,
  onChange,
  hint,
  showBodyHint,
}: {
  action: Extract<AutomationAction, { type: 'add_page' }>;
  database: Database | null;
  onChange: (a: AutomationAction) => void;
  hint: string;
  showBodyHint?: boolean;
}) {
  const target = useTargetDatabase(action.databaseId || null, database);
  return (
    <div className="space-y-2">
      <Row label="Add to">
        <DatabasePicker value={action.databaseId} current={database} onChange={(databaseId) => onChange({ ...action, databaseId, templateId: null, values: {} })} />
      </Row>
      {target.templates.length > 0 && (
        <Row label="Template">
          <select value={action.templateId || ''} onChange={(e) => onChange({ ...action, templateId: e.target.value || null })} className={field}>
            <option value="">Blank page</option>
            {target.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title || 'Untitled template'}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row label="Title">
        <input value={action.title || ''} maxLength={2000} onChange={(e) => onChange({ ...action, title: e.target.value })} placeholder="e.g. Follow up: {{title}}" className={field} />
        <p className="hint">
          {hint}
          {showBodyHint ? ' JSON fields named like a property fill that property automatically.' : ''}
        </p>
      </Row>
      {target.database && (
        <Row label="Properties">
          <ValuesEditor database={target.database} values={action.values || {}} onChange={(values) => onChange({ ...action, values })} />
        </Row>
      )}
    </div>
  );
}

function EditPagesEditor({ action, database, onChange }: { action: Extract<AutomationAction, { type: 'edit_pages' }>; database: Database | null; onChange: (a: AutomationAction) => void }) {
  const target = useTargetDatabase(action.databaseId || null, database);
  const filterAnchor = usePopover();
  const count = action.filter ? action.filter.children.length : 0;
  return (
    <div className="space-y-2">
      <Row label="In">
        <DatabasePicker value={action.databaseId} current={database} onChange={(databaseId) => onChange({ ...action, databaseId, filter: null, values: {} })} />
      </Row>
      {target.database && (
        <>
          <Row label="Pages where">
            <div className="flex flex-wrap items-start gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={filterAnchor.toggle}>
                {count ? `${count} filter${count === 1 ? '' : 's'}` : 'All pages'}
              </button>
              <PreviewButton databaseId={action.databaseId} filter={action.filter} />
            </div>
            <Popover open={filterAnchor.open} anchor={filterAnchor.anchor} onClose={filterAnchor.close}>
              <FilterEditor filter={action.filter} schema={target.database.properties} order={target.database.propertyOrder} onChange={(filter) => onChange({ ...action, filter })} />
            </Popover>
          </Row>
          <Row label="Set">
            <ValuesEditor database={target.database} values={action.values} onChange={(values) => onChange({ ...action, values })} />
          </Row>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Property values
// ---------------------------------------------------------------------------

export function ValuesEditor({
  database,
  values,
  onChange,
}: {
  database: Database;
  values: Record<string, ActionValue>;
  onChange: (values: Record<string, ActionValue>) => void;
}) {
  const writable = database.propertyOrder.map((id) => database.properties[id]).filter((p): p is PropertyDef => !!p && isWritableProperty(p));
  const unused = writable.filter((p) => !(p.id in values));
  const entries = Object.entries(values);
  return (
    <div className="space-y-1.5">
      {entries.map(([propertyId, value]) => {
        const prop = database.properties[propertyId];
        return (
          <div key={propertyId} className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Property"
              value={propertyId}
              onChange={(e) => {
                const next: Record<string, ActionValue> = {};
                for (const [k, v] of entries) next[k === propertyId ? e.target.value : k] = k === propertyId ? defaultValue(database.properties[e.target.value]) : v;
                onChange(next);
              }}
              className={`${field} w-[140px]`}
            >
              {!prop && <option value={propertyId}>Deleted property</option>}
              {[prop, ...unused].filter(Boolean).map((p) => (
                <option key={p!.id} value={p!.id}>
                  {p!.name}
                </option>
              ))}
            </select>
            {prop ? <ValueEditor prop={prop} value={value} onChange={(v) => onChange({ ...values, [propertyId]: v })} /> : <span className="text-[12px] text-rose-300">Remove this — the property was deleted.</span>}
            <button
              type="button"
              aria-label="Remove"
              onClick={() => {
                const next = { ...values };
                delete next[propertyId];
                onChange(next);
              }}
              className="btn btn-ghost btn-icon btn-sm text-fg-subtle"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
      {unused.length > 0 && (
        <select aria-label="Add property" value="" onChange={(e) => e.target.value && onChange({ ...values, [e.target.value]: defaultValue(database.properties[e.target.value]) })} className={`${field} w-[180px]`}>
          <option value="">+ Set a property…</option>
          {unused.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function defaultValue(prop: PropertyDef | undefined): ActionValue {
  if (!prop) return { kind: 'clear' };
  switch (prop.type) {
    case 'person':
      return { kind: 'trigger_user' };
    case 'date':
      return { kind: 'today' };
    case 'relation':
      return { kind: 'trigger_page' };
    case 'checkbox':
      return { kind: 'literal', value: true };
    case 'select':
    case 'status': {
      const first = propertyOptions(prop)[0];
      return { kind: 'literal', value: first?.id ?? null };
    }
    default:
      return { kind: 'literal', value: '' };
  }
}

function valueOfKind(prop: PropertyDef, kind: ActionValue['kind']): ActionValue {
  switch (kind) {
    case 'literal': {
      const d = defaultValue(prop);
      return d.kind === 'literal' ? d : { kind: 'literal', value: null };
    }
    case 'today':
      return { kind, offsetDays: 0 };
    case 'relation_add':
      return { kind, pageIds: [] };
    default:
      return { kind };
  }
}

export function ValueEditor({ prop, value, onChange }: { prop: PropertyDef; value: ActionValue; onChange: (v: ActionValue) => void }) {
  const kinds = valueKindsFor(prop);
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      <select
        aria-label="How"
        value={value.kind}
        onChange={(e) => onChange(valueOfKind(prop, e.target.value as ActionValue['kind']))}
        className={`${field} w-[170px]`}
      >
        {kinds.map((k) => (
          <option key={k} value={k}>
            {VALUE_KIND_LABEL[k]}
          </option>
        ))}
      </select>
      {value.kind === 'literal' && <LiteralInput prop={prop} value={value.value} onChange={(v) => onChange({ kind: 'literal', value: v })} />}
      {value.kind === 'today' && (
        <span className="flex items-center gap-1.5 text-[13px] text-fg-muted">
          <select aria-label="Offset direction" value={(value.offsetDays || 0) < 0 ? '-' : '+'} onChange={(e) => onChange({ kind: 'today', offsetDays: Math.abs(value.offsetDays || 0) * (e.target.value === '-' ? -1 : 1) })} className={`${field} w-16`}>
            <option value="+">+</option>
            <option value="-">−</option>
          </select>
          <input type="number" min={0} max={3650} value={Math.abs(value.offsetDays || 0)} onChange={(e) => onChange({ kind: 'today', offsetDays: Math.min(3650, Math.max(0, Number(e.target.value) || 0)) * ((value.offsetDays || 0) < 0 ? -1 : 1) })} className={`${field} w-20`} aria-label="Days" />
          days
        </span>
      )}
      {value.kind === 'relation_add' && prop.type === 'relation' && <RelationPicker prop={prop} value={value.pageIds} onChange={(pageIds) => onChange({ kind: 'relation_add', pageIds })} />}
    </span>
  );
}

function RelationPicker({ prop, value, onChange }: { prop: PropertyDef & { type: 'relation' }; value: string[]; onChange: (ids: string[]) => void }) {
  const target = useTargetDatabase(prop.targetDatabaseId, null);
  const byId = new Map(target.rows.map((r) => [r.id, r]));
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {value.map((id) => (
        <span key={id} className="badge badge-neutral">
          {byId.get(id)?.title || 'Untitled'}
          <button type="button" aria-label="Remove" onClick={() => onChange(value.filter((x) => x !== id))}>
            ×
          </button>
        </span>
      ))}
      <select aria-label="Add page" value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} className={`${field} w-[180px]`}>
        <option value="">Add a page…</option>
        {target.rows
          .filter((r) => !value.includes(r.id))
          .map((r) => (
            <option key={r.id} value={r.id}>
              {r.title || 'Untitled'}
            </option>
          ))}
      </select>
    </span>
  );
}

function LiteralInput({ prop, value, onChange }: { prop: PropertyDef; value: PropertyValue; onChange: (v: PropertyValue) => void }) {
  const members = useWorkspaceStore((s) => s.members);
  const cls = `${field} min-w-[120px] flex-1`;
  switch (prop.type) {
    case 'select':
    case 'status':
      return (
        <select aria-label="Value" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || null)} className={cls}>
          <option value="">Empty</option>
          {propertyOptions(prop).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    case 'multi_select': {
      const ids = Array.isArray(value) ? (value as string[]) : [];
      return (
        <span className="flex flex-wrap gap-x-2.5 gap-y-1">
          {propertyOptions(prop).map((o) => (
            <label key={o.id} className="flex items-center gap-1 text-[13px] text-fg-muted">
              <input type="checkbox" checked={ids.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...ids, o.id] : ids.filter((x) => x !== o.id))} />
              {o.name}
            </label>
          ))}
        </span>
      );
    }
    case 'checkbox':
      return (
        <select aria-label="Value" value={value === true ? 'true' : 'false'} onChange={(e) => onChange(e.target.value === 'true')} className={cls}>
          <option value="true">Checked</option>
          <option value="false">Unchecked</option>
        </select>
      );
    case 'person': {
      const uids = Array.isArray(value) ? (value as string[]) : [];
      return (
        <select aria-label="Person" value={uids[0] || ''} onChange={(e) => onChange(e.target.value ? [e.target.value] : null)} className={cls}>
          <option value="">Nobody</option>
          {members.map((m) => (
            <option key={m.uid} value={m.uid}>
              {m.displayName}
            </option>
          ))}
        </select>
      );
    }
    case 'date': {
      const start = value && typeof value === 'object' && !Array.isArray(value) && 'start' in value ? String(value.start).slice(0, 10) : '';
      return <input type="date" aria-label="Date" value={start} onChange={(e) => onChange(e.target.value ? { start: e.target.value, end: null } : null)} className={cls} />;
    }
    case 'number':
      return <input type="number" aria-label="Number" value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} className={cls} />;
    default:
      return <input aria-label="Value" value={typeof value === 'string' ? value : ''} maxLength={2000} onChange={(e) => onChange(e.target.value)} placeholder="Text or {{title}}" className={cls} />;
  }
}
