'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AtSign,
  ArrowUpRight,
  Building2,
  Calendar,
  CheckSquare,
  Sigma,
  SquareFunction,
  MousePointerClick,
  Sparkles,
  CircleDot,
  Clock,
  EyeOff,
  Hash,
  Link as LinkIcon,
  List,
  ListChecks,
  Paperclip,
  Phone,
  Tag,
  Text,
  Trash2,
  Type,
  User,
  UserCog,
  type LucideIcon,
} from 'lucide-react';
import { MenuItem, MenuLabel, MenuSeparator, Popover } from '@/components/workspace/ui/Popover';
import { useAiStatus } from '@/lib/workspace/client/aiStatus';
import { CrmLinkSettings } from './CrmLinkCell';
import { openFormulaEditor } from './FormulaEditor';
import { updateDatabase, updateView } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { wsApi } from '@/lib/workspace/client/api';
import { useComputedStore } from '@/lib/workspace/client/computedStore';
import { loadDatabaseSchema } from '@/lib/workspace/client/related';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { COLORS, makeProperty, OPTION_DOT_CLASS, PROPERTY_TYPE_LABEL } from '@/lib/workspace/shared/properties';
import { ROLLUP_LABEL, rollupAggregationsFor } from '@/lib/workspace/shared/relations';
import { PHASE1_PROPERTY_TYPES, type Database, type DatabaseView, type PropertyDef, type PropertyType, type SelectOption } from '@/lib/workspace/shared/types';

// Settings panes for automation buttons, Calendar sync and AI autofill load only when a
// property menu shows them (keeps automations/Google/AI code off the page's first load).
const ButtonPropertyEditor = dynamic(() => import('@/components/workspace/automations/ButtonPropertyEditor').then((m) => m.ButtonPropertyEditor), { ssr: false });
const AiAutofillSettings = dynamic(() => import('@/components/workspace/ai/AiAutofillSettings').then((m) => m.AiAutofillSettings), { ssr: false });
const CalendarSyncSettings = dynamic(() => import('@/components/workspace/integrations/CalendarSyncSettings').then((m) => m.CalendarSyncSettings), { ssr: false });

export const PROPERTY_ICON: Partial<Record<PropertyType, LucideIcon>> = {
  title: Type,
  text: Text,
  number: Hash,
  select: CircleDot,
  multi_select: List,
  status: ListChecks,
  date: Calendar,
  person: User,
  files: Paperclip,
  checkbox: CheckSquare,
  url: LinkIcon,
  email: AtSign,
  phone: Phone,
  created_time: Clock,
  last_edited_time: Clock,
  created_by: UserCog,
  last_edited_by: UserCog,
  unique_id: Tag,
  relation: ArrowUpRight,
  rollup: Sigma,
  formula: SquareFunction,
  button: MousePointerClick,
  crm_link: Building2,
  ai_autofill: Sparkles,
};

/** Types in the "+ Add property" menu (Phase 1 types plus relation and rollup). */
const ADDABLE_TYPES: PropertyType[] = [...PHASE1_PROPERTY_TYPES, 'relation', 'rollup', 'formula', 'crm_link', 'button', 'ai_autofill'];

export function PropertyTypeIcon({ type, className = 'h-3.5 w-3.5' }: { type: PropertyType; className?: string }) {
  const Icon = PROPERTY_ICON[type] || Text;
  return <Icon className={`shrink-0 text-fg-subtle ${className}`} strokeWidth={1.75} />;
}

async function saveSchema(database: Database, properties: Record<string, PropertyDef>, propertyOrder = database.propertyOrder) {
  try {
    await updateDatabase(database.id, { properties, propertyOrder });
  } catch (err) {
    toast.error(err, 'Could not update the database.');
  }
}

/** Convert a property to another type, keeping what can be kept (options, name). */
function convertProperty(prop: PropertyDef, type: PropertyType): PropertyDef {
  const fresh = makeProperty(type, prop.name);
  const next = { ...fresh, id: prop.id } as PropertyDef;
  const oldOptions = prop.type === 'select' || prop.type === 'multi_select' ? prop.options : prop.type === 'status' ? [...prop.groups.todo, ...prop.groups.inProgress, ...prop.groups.complete] : [];
  if ((next.type === 'select' || next.type === 'multi_select') && oldOptions.length) next.options = oldOptions;
  return next;
}

/** Add a new property and show it in the current view. */
export function AddPropertyMenu({ anchor, onClose, database, view }: { anchor: HTMLElement | null; onClose: () => void; database: Database; view: DatabaseView | null }) {
  const [step, setStep] = useState<'type' | 'relation'>('type');
  const aiAvailable = !!useAiStatus()?.available;
  const close = () => {
    setStep('type');
    onClose();
  };
  const show = async (propertyId: string) => {
    if (view) await updateView(view.id, { visibleProperties: [...view.visibleProperties, propertyId] }).catch(() => undefined);
  };
  const add = async (type: PropertyType) => {
    if (type === 'relation') return setStep('relation');
    if (type === 'formula') {
      // Created when the formula is saved in the editor.
      close();
      return openFormulaEditor({ databaseId: database.id, propertyId: null, view });
    }
    close();
    const prop = makeProperty(type);
    await saveSchema(database, { ...database.properties, [prop.id]: prop }, [...database.propertyOrder, prop.id]);
    await show(prop.id);
  };
  return (
    <Popover open={!!anchor} anchor={anchor} onClose={close} width={step === 'relation' ? 300 : 240} align="end">
      {step === 'type' ? (
        <>
          <MenuLabel>Property type</MenuLabel>
          {ADDABLE_TYPES.filter((t) => t !== 'ai_autofill' || aiAvailable).map((t) => (
            <MenuItem key={t} icon={PROPERTY_ICON[t]} onClick={() => void add(t)}>
              {PROPERTY_TYPE_LABEL[t]}
            </MenuItem>
          ))}
        </>
      ) : (
        <RelationSetup
          database={database}
          onCancel={() => setStep('type')}
          onCreated={(id) => {
            close();
            void show(id);
          }}
        />
      )}
    </Popover>
  );
}

/** Databases a relation can point at: full-page databases the user can see, plus this one. */
function useRelationTargets(database: Database) {
  const pages = useWorkspaceStore((s) => s.pages);
  return React.useMemo(() => {
    const list = Object.values(pages)
      .filter((p) => p.isDatabaseContainer && p.containedDatabaseId && !p.deletedAt && p.containedDatabaseId !== database.id)
      .map((p) => ({ id: p.containedDatabaseId as string, title: p.title || 'Untitled database' }))
      .sort((a, b) => a.title.localeCompare(b.title));
    return [{ id: database.id, title: `${database.title || 'Untitled database'} (this database)` }, ...list];
  }, [pages, database.id, database.title]);
}

/** Choose the related database, two-way or not, and a limit. */
function RelationSetup({ database, onCancel, onCreated }: { database: Database; onCancel: () => void; onCreated: (propertyId: string) => void }) {
  const targets = useRelationTargets(database);
  const [targetId, setTargetId] = useState('');
  const [twoWay, setTwoWay] = useState(true);
  const [single, setSingle] = useState(false);
  const [busy, setBusy] = useState(false);
  const target = targets.find((t) => t.id === targetId);
  const create = async () => {
    if (!targetId) return;
    setBusy(true);
    try {
      const res = await wsApi.databaseSchema(database.id, {
        action: 'add_relation',
        targetDatabaseId: targetId,
        name: targetId === database.id ? 'Related' : target?.title,
        twoWay,
        reverseName: twoWay ? `Related to ${database.title || 'Untitled database'}` : undefined,
        limit: single ? 1 : null,
      });
      if (res.propertyId) onCreated(res.propertyId);
    } catch (err) {
      toast.error(err, 'Could not add the relation.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 p-2">
      <p className="text-[12px] font-medium text-fg-muted">Relation to…</p>
      <select autoFocus aria-label="Related database" value={targetId} onChange={(e) => setTargetId(e.target.value)} className="input h-8 w-full text-[13px]">
        <option value="">Choose a database</option>
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      <label className="flex items-start gap-2 text-[13px] text-fg-muted">
        <input type="checkbox" className="mt-0.5" checked={twoWay} onChange={(e) => setTwoWay(e.target.checked)} />
        <span>
          Show on {target ? (targetId === database.id ? 'this database' : target.title) : 'the related database'}
          <span className="block text-[11px] text-fg-subtle">Adds a matching property there that stays in sync. You need edit access to it.</span>
        </span>
      </label>
      <label className="flex items-center gap-2 text-[13px] text-fg-muted">
        <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} />
        Limit to one page
      </label>
      <p className="text-[11px] text-fg-subtle">Only full-page databases are listed.</p>
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} className="btn btn-ghost btn-sm">
          Back
        </button>
        <button type="button" disabled={!targetId || busy} onClick={() => void create()} className="btn btn-primary btn-sm">
          Add relation
        </button>
      </div>
    </div>
  );
}

/** Relation settings in the column menu: target (read-only), two-way, limit. */
function RelationSettings({ database, prop }: { database: Database; prop: PropertyDef & { type: 'relation' } }) {
  const targets = useRelationTargets(database);
  const known = useComputedStore((s) => s.rowsByDatabase[prop.targetDatabaseId]);
  const title = targets.find((t) => t.id === prop.targetDatabaseId)?.title || known?.title || 'another database';
  const run = (input: Parameters<typeof wsApi.databaseSchema>[1]) =>
    wsApi.databaseSchema(database.id, input).catch((err) => toast.error(err, 'Could not update the relation.'));
  return (
    <div className="space-y-1 px-2 pb-1 text-[13px] text-fg-muted">
      <p className="truncate text-[12px] text-fg-subtle">Related to {title}</p>
      <label className="flex h-7 items-center gap-2">
        <input type="checkbox" checked={prop.twoWay} onChange={(e) => void run({ action: 'update_relation', propertyId: prop.id, twoWay: e.target.checked })} />
        Two-way
      </label>
      <label className="flex h-7 items-center gap-2">
        <input type="checkbox" checked={prop.limit === 1} onChange={(e) => void run({ action: 'update_relation', propertyId: prop.id, limit: e.target.checked ? 1 : null })} />
        Limit to one page
      </label>
    </div>
  );
}

/** Rollup settings: which relation, which property of the related pages, and how to combine. */
function RollupSettings({ database, prop, onChange }: { database: Database; prop: PropertyDef & { type: 'rollup' }; onChange: (next: PropertyDef) => void }) {
  const relations = Object.values(database.properties).filter((p): p is PropertyDef & { type: 'relation' } => p.type === 'relation');
  const relation = relations.find((r) => r.id === prop.relationPropertyId);
  const targetDb = useComputedStore((s) => (relation ? s.rowsByDatabase[relation.targetDatabaseId] : undefined));
  const targetSchema = useTargetSchema(relation?.targetDatabaseId);
  const targetProps = targetSchema ? Object.values(targetSchema).filter((p) => p.type !== 'rollup' && p.type !== 'button') : [];
  const targetProp = targetSchema?.[prop.targetPropertyId];
  const aggregations = rollupAggregationsFor(targetProp);
  if (!relations.length) return <p className="px-2 pb-1 text-[12px] text-fg-subtle">Add a relation first, then roll up its pages’ properties here.</p>;
  return (
    <div className="space-y-1 px-1 pb-1">
      <select
        aria-label="Relation"
        value={prop.relationPropertyId}
        onChange={(e) => onChange({ ...prop, relationPropertyId: e.target.value, targetPropertyId: '', aggregation: 'count' })}
        className="input h-8 w-full text-[13px]"
      >
        <option value="">Relation…</option>
        {relations.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Property to roll up"
        value={prop.targetPropertyId}
        disabled={!relation || !targetSchema}
        onChange={(e) => {
          const next = targetSchema?.[e.target.value];
          const allowed = rollupAggregationsFor(next);
          onChange({ ...prop, targetPropertyId: e.target.value, aggregation: allowed.includes(prop.aggregation) ? prop.aggregation : allowed[0] ?? 'count' });
        }}
        className="input h-8 w-full text-[13px]"
      >
        <option value="">{relation && targetDb?.denied ? 'No access to that database' : 'Property…'}</option>
        {targetProps.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Calculate"
        value={prop.aggregation}
        disabled={!targetProp}
        onChange={(e) => onChange({ ...prop, aggregation: e.target.value as typeof prop.aggregation })}
        className="input h-8 w-full text-[13px]"
      >
        {aggregations.map((a) => (
          <option key={a} value={a}>
            {ROLLUP_LABEL[a]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Schema of a related database, from the rows the computed store has loaded. */
function useTargetSchema(databaseId: string | undefined): Record<string, PropertyDef> | null {
  const [schema, setSchema] = useState<Record<string, PropertyDef> | null>(null);
  React.useEffect(() => {
    if (!databaseId) {
      setSchema(null);
      return;
    }
    let cancelled = false;
    void loadDatabaseSchema(databaseId).then((s) => {
      if (!cancelled) setSchema(s);
    });
    return () => {
      cancelled = true;
    };
  }, [databaseId]);
  return schema;
}

/** Column header menu: rename, type, format, options, sort, hide, move, delete. */
export function PropertyHeaderMenu({
  anchor,
  onClose,
  database,
  view,
  prop,
  editable,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  database: Database;
  view: DatabaseView | null;
  prop: PropertyDef;
  editable: boolean;
}) {
  const [name, setName] = useState(prop.name);
  const [typeAnchor, setTypeAnchor] = useState<HTMLElement | null>(null);
  const isTitle = prop.type === 'title';

  const patch = (next: PropertyDef) => saveSchema(database, { ...database.properties, [prop.id]: next });

  const rename = () => {
    const n = name.trim();
    if (n && n !== prop.name) void patch({ ...prop, name: n.slice(0, 100) });
  };

  const sortBy = (direction: 'asc' | 'desc') => {
    onClose();
    if (view) void updateView(view.id, { sorts: [{ propertyId: prop.id, direction }, ...view.sorts.filter((s) => s.propertyId !== prop.id)] });
  };

  const hide = () => {
    onClose();
    if (view) void updateView(view.id, { visibleProperties: view.visibleProperties.filter((id) => id !== prop.id) });
  };

  const move = (delta: -1 | 1) => {
    if (!view) return;
    const list = [...view.visibleProperties];
    const i = list.indexOf(prop.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    void updateView(view.id, { visibleProperties: list });
  };

  const remove = () => {
    if (!window.confirm(`Delete the “${prop.name}” property? Its values will be hidden from every view.`)) return;
    onClose();
    // The server removes a two-way relation's other side and turns off sub-items/dependencies.
    void wsApi.databaseSchema(database.id, { action: 'delete_property', propertyId: prop.id }).catch((err) => toast.error(err, 'Could not delete the property.'));
  };

  return (
    <Popover open={!!anchor} anchor={anchor} onClose={() => { rename(); onClose(); }} width={260}>
      {editable ? (
        <div className="p-1">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                rename();
                onClose();
              }
            }}
            aria-label="Property name"
            className="input h-8"
          />
        </div>
      ) : (
        <MenuLabel>{prop.name}</MenuLabel>
      )}

      {editable && !isTitle && prop.type !== 'relation' && (
        <>
          <MenuItem icon={PROPERTY_ICON[prop.type]} onClick={(e) => setTypeAnchor(e.currentTarget as HTMLElement)}>
            Type: {PROPERTY_TYPE_LABEL[prop.type]}
          </MenuItem>
          <Popover open={!!typeAnchor} anchor={typeAnchor} onClose={() => setTypeAnchor(null)} side="right" width={220}>
            {PHASE1_PROPERTY_TYPES.map((t) => (
              <MenuItem
                key={t}
                icon={PROPERTY_ICON[t]}
                active={t === prop.type}
                onClick={() => {
                  setTypeAnchor(null);
                  if (t !== prop.type) void patch(convertProperty(prop, t));
                }}
              >
                {PROPERTY_TYPE_LABEL[t]}
              </MenuItem>
            ))}
          </Popover>
        </>
      )}

      {editable && prop.type === 'number' && (
        <div className="flex gap-1 p-1">
          <select
            aria-label="Number format"
            value={prop.format === 'currency' ? `currency:${prop.currency || 'NGN'}` : prop.format}
            onChange={(e) => {
              const [format, currency] = e.target.value.split(':');
              void patch({ ...prop, format: format as 'number' | 'percent' | 'currency', ...(currency ? { currency: currency as 'NGN' } : {}) });
            }}
            className="input h-8 flex-1 text-[13px]"
          >
            <option value="number">Number</option>
            <option value="percent">Percent</option>
            <option value="currency:NGN">Naira (₦)</option>
            <option value="currency:USD">US dollar ($)</option>
            <option value="currency:GBP">Pound (£)</option>
            <option value="currency:EUR">Euro (€)</option>
          </select>
          <select
            aria-label="Decimal places"
            value={prop.decimals ?? ''}
            onChange={(e) => void patch({ ...prop, decimals: e.target.value === '' ? undefined : Number(e.target.value) })}
            className="input h-8 w-20 text-[13px]"
          >
            <option value="">Auto</option>
            {[0, 1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n} dp
              </option>
            ))}
          </select>
        </div>
      )}

      {prop.type === 'date' && (
        <div className="px-1 pb-1">
          <CalendarSyncSettings database={database} property={prop} editable={editable} />
        </div>
      )}
      {editable && prop.type === 'date' && (
        <label className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
          <input type="checkbox" checked={prop.includeTime} onChange={(e) => void patch({ ...prop, includeTime: e.target.checked })} />
          Include time
        </label>
      )}

      {editable && prop.type === 'relation' && <RelationSettings database={database} prop={prop} />}
      {editable && prop.type === 'crm_link' && <CrmLinkSettings prop={prop} onChange={(next) => void patch(next)} />}
      {prop.type === 'button' && (
        <div className="px-1 pb-1">
          <ButtonPropertyEditor
            database={database}
            property={prop}
            readOnly={!editable}
            onChange={(actions) => void patch({ ...prop, actions })}
            onLabelChange={(label) => void patch({ ...prop, label: label.slice(0, 60) })}
          />
        </div>
      )}
      {editable && prop.type === 'rollup' && <RollupSettings database={database} prop={prop} onChange={(next) => void patch(next)} />}
      {prop.type === 'formula' && (
        <MenuItem
          icon={SquareFunction}
          disabled={!editable}
          onClick={() => {
            onClose();
            openFormulaEditor({ databaseId: database.id, propertyId: prop.id, view });
          }}
        >
          Edit formula
        </MenuItem>
      )}
      {prop.type === 'ai_autofill' && <AiAutofillSettings database={database} prop={prop} editable={editable} onChange={(next) => void patch(next)} />}

      {editable && prop.type === 'person' && (
        <label className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
          <input type="checkbox" checked={prop.allowMultiple} onChange={(e) => void patch({ ...prop, allowMultiple: e.target.checked })} />
          Allow multiple people
        </label>
      )}

      {editable && prop.type === 'unique_id' && (
        <div className="p-1">
          <input
            defaultValue={prop.prefix || ''}
            placeholder="Prefix, e.g. TASK"
            aria-label="ID prefix"
            onBlur={(e) => void patch({ ...prop, prefix: e.target.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) })}
            className="input h-8"
          />
        </div>
      )}

      {editable && (prop.type === 'select' || prop.type === 'multi_select') && (
        <OptionList options={prop.options} onChange={(options) => void patch({ ...prop, options })} />
      )}
      {editable && prop.type === 'status' && (
        <>
          <MenuLabel>To-do</MenuLabel>
          <OptionList options={prop.groups.todo} onChange={(todo) => void patch({ ...prop, groups: { ...prop.groups, todo } })} />
          <MenuLabel>In progress</MenuLabel>
          <OptionList options={prop.groups.inProgress} onChange={(inProgress) => void patch({ ...prop, groups: { ...prop.groups, inProgress } })} />
          <MenuLabel>Complete</MenuLabel>
          <OptionList options={prop.groups.complete} onChange={(complete) => void patch({ ...prop, groups: { ...prop.groups, complete } })} />
        </>
      )}

      <MenuSeparator />
      <MenuItem icon={ArrowUp} onClick={() => sortBy('asc')} disabled={!editable}>
        Sort ascending
      </MenuItem>
      <MenuItem icon={ArrowDown} onClick={() => sortBy('desc')} disabled={!editable}>
        Sort descending
      </MenuItem>
      {editable && view && (
        <>
          <MenuItem icon={ArrowLeft} onClick={() => move(-1)}>
            Move left
          </MenuItem>
          <MenuItem icon={ArrowRight} onClick={() => move(1)}>
            Move right
          </MenuItem>
        </>
      )}
      {editable && !isTitle && (
        <>
          <MenuItem icon={EyeOff} onClick={hide}>
            Hide in view
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger onClick={remove}>
            Delete property
          </MenuItem>
        </>
      )}
    </Popover>
  );
}

function OptionList({ options, onChange }: { options: SelectOption[]; onChange: (o: SelectOption[]) => void }) {
  return (
    <div className="space-y-0.5 px-1 pb-1">
      {options.map((o, i) => (
        <div key={o.id} className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={`Change colour of ${o.name}`}
            onClick={() => onChange(options.map((x, j) => (j === i ? { ...x, color: COLORS[(COLORS.indexOf(x.color) + 1) % COLORS.length] } : x)))}
            className={`h-3 w-3 shrink-0 rounded-full ${OPTION_DOT_CLASS[o.color]}`}
          />
          <input
            defaultValue={o.name}
            aria-label="Option name"
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== o.name) onChange(options.map((x, j) => (j === i ? { ...x, name } : x)));
            }}
            className="input h-7 flex-1 text-[13px]"
          />
          <button
            type="button"
            aria-label={`Delete ${o.name}`}
            onClick={() => onChange(options.filter((_, j) => j !== i))}
            className="text-fg-subtle hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {options.length === 0 && <p className="px-1 text-[12px] text-fg-subtle">Options are created as you type them into cells.</p>}
    </div>
  );
}
