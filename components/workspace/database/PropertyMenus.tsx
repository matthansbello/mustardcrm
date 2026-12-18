'use client';

import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AtSign,
  Calendar,
  CheckSquare,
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
import { updateDatabase, updateView } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { COLORS, makeProperty, OPTION_DOT_CLASS, PROPERTY_TYPE_LABEL } from '@/lib/workspace/shared/properties';
import { PHASE1_PROPERTY_TYPES, type Database, type DatabaseView, type PropertyDef, type PropertyType, type SelectOption } from '@/lib/workspace/shared/types';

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
};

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
  const add = async (type: PropertyType) => {
    onClose();
    const prop = makeProperty(type);
    await saveSchema(database, { ...database.properties, [prop.id]: prop }, [...database.propertyOrder, prop.id]);
    if (view) await updateView(view.id, { visibleProperties: [...view.visibleProperties, prop.id] }).catch(() => undefined);
  };
  return (
    <Popover open={!!anchor} anchor={anchor} onClose={onClose} width={240} align="end">
      <MenuLabel>Property type</MenuLabel>
      {PHASE1_PROPERTY_TYPES.map((t) => (
        <MenuItem key={t} icon={PROPERTY_ICON[t]} onClick={() => void add(t)}>
          {PROPERTY_TYPE_LABEL[t]}
        </MenuItem>
      ))}
    </Popover>
  );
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
    const properties = { ...database.properties };
    delete properties[prop.id];
    void saveSchema(database, properties, database.propertyOrder.filter((id) => id !== prop.id));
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

      {editable && !isTitle && (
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

      {editable && prop.type === 'date' && (
        <label className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
          <input type="checkbox" checked={prop.includeTime} onChange={(e) => void patch({ ...prop, includeTime: e.target.checked })} />
          Include time
        </label>
      )}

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
