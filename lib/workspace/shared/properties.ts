/**
 * Property schema helpers: defaults for new databases and properties, and option colours.
 */
import { shortId } from './ids';
import type { Color, PropertyDef, PropertyType, SelectOption } from './types';

export const COLORS: Color[] = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];

export const PROPERTY_TYPE_LABEL: Record<PropertyType, string> = {
  title: 'Title',
  text: 'Text',
  number: 'Number',
  select: 'Select',
  multi_select: 'Multi-select',
  status: 'Status',
  date: 'Date',
  person: 'Person',
  files: 'Files & media',
  checkbox: 'Checkbox',
  url: 'URL',
  email: 'Email',
  phone: 'Phone',
  relation: 'Relation',
  rollup: 'Rollup',
  formula: 'Formula',
  created_time: 'Created time',
  created_by: 'Created by',
  last_edited_time: 'Last edited time',
  last_edited_by: 'Last edited by',
  unique_id: 'ID',
  crm_link: 'CRM record',
  button: 'Button',
  ai_autofill: 'AI autofill',
};

/** Types whose value is computed from page metadata and can't be edited in a cell. */
export const READONLY_PROPERTY_TYPES = new Set<PropertyType>([
  'created_time',
  'created_by',
  'last_edited_time',
  'last_edited_by',
  'unique_id',
  'formula',
  'rollup',
  'button',
  // Filled by AI on the server (Generate / Regenerate in the cell), not typed in.
  'ai_autofill',
]);

export function option(name: string, color: Color): SelectOption {
  return { id: shortId(), name, color };
}

/** Next colour for a new select option, cycling through the palette. */
export function nextColor(existing: SelectOption[]): Color {
  const palette = COLORS.filter((c) => c !== 'default');
  return palette[existing.length % palette.length];
}

export function defaultStatusGroups() {
  return {
    todo: [option('Not started', 'gray')],
    inProgress: [option('In progress', 'blue')],
    complete: [option('Done', 'green')],
  };
}

/** A fresh property definition of `type`. */
export function makeProperty(type: PropertyType, name?: string): PropertyDef {
  const id = shortId();
  const label = name || PROPERTY_TYPE_LABEL[type];
  switch (type) {
    case 'number':
      return { id, name: label, type, format: 'number' };
    case 'select':
    case 'multi_select':
      return { id, name: label, type, options: [] };
    case 'status':
      return { id, name: label, type, groups: defaultStatusGroups() };
    case 'date':
      return { id, name: label, type, includeTime: false, dateFormat: 'short' };
    case 'person':
      return { id, name: label, type, allowMultiple: true };
    case 'unique_id':
      return { id, name: label, type, prefix: '' };
    case 'relation':
      return { id, name: label, type, targetDatabaseId: '', twoWay: false };
    case 'rollup':
      return { id, name: label, type, relationPropertyId: '', targetPropertyId: '', aggregation: 'count' };
    case 'formula':
      return { id, name: label, type, expression: '' };
    case 'crm_link':
      return { id, name: label, type, crmCollection: 'contacts' };
    case 'button':
      return { id, name: label, type, label: 'Run', actions: [] };
    case 'ai_autofill':
      return { id, name: label, type, task: 'summary', sourcePropertyIds: [], includePageContent: true, autoUpdate: true };
    default:
      return { id, name: label, type } as PropertyDef;
  }
}

/** Schema for a brand-new database: Name, Status, Assignee, Due date, Tags. */
export function defaultDatabaseSchema(): {
  properties: Record<string, PropertyDef>;
  propertyOrder: string[];
  titlePropertyId: string;
} {
  const title: PropertyDef = { id: 'title', name: 'Name', type: 'title' };
  const status = makeProperty('status', 'Status');
  const assignee = makeProperty('person', 'Assignee');
  const due = makeProperty('date', 'Due date');
  const tags: PropertyDef = { ...makeProperty('multi_select', 'Tags'), type: 'multi_select', options: [] };
  const list = [title, status, assignee, due, tags];
  return {
    properties: Object.fromEntries(list.map((p) => [p.id, p])),
    propertyOrder: list.map((p) => p.id),
    titlePropertyId: title.id,
  };
}

/** All options of a select / multi_select / status property, in display order. */
export function propertyOptions(prop: PropertyDef): SelectOption[] {
  if (prop.type === 'select' || prop.type === 'multi_select') return prop.options;
  if (prop.type === 'status') return [...prop.groups.todo, ...prop.groups.inProgress, ...prop.groups.complete];
  return [];
}

/** Flat UI colour classes for option chips (dark theme, matching the CRM badges). */
export const OPTION_CHIP_CLASS: Record<Color, string> = {
  default: 'bg-surface-3 text-fg border-line-strong',
  gray: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/25',
  brown: 'bg-amber-900/30 text-amber-200 border-amber-800/40',
  orange: 'bg-orange-500/15 text-orange-300 border-orange-500/25',
  yellow: 'bg-yellow-500/15 text-yellow-200 border-yellow-500/25',
  green: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
  blue: 'bg-blue-500/15 text-blue-300 border-blue-500/25',
  purple: 'bg-violet-500/15 text-violet-300 border-violet-500/25',
  pink: 'bg-pink-500/15 text-pink-300 border-pink-500/25',
  red: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
};

export const OPTION_DOT_CLASS: Record<Color, string> = {
  default: 'bg-fg-subtle',
  gray: 'bg-zinc-400',
  brown: 'bg-amber-700',
  orange: 'bg-orange-400',
  yellow: 'bg-yellow-400',
  green: 'bg-emerald-400',
  blue: 'bg-blue-400',
  purple: 'bg-violet-400',
  pink: 'bg-pink-400',
  red: 'bg-rose-400',
};
