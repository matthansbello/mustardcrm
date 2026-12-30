/**
 * Action values and message templates for the automation engine. Pure.
 */
import { propertyOptions, READONLY_PROPERTY_TYPES } from '../../shared/properties';
import { sanitizeValue } from '../../shared/propertyValues';
import { asStringArray, getRowValue, valueToText } from '../../shared/query/values';
import { dayFromIndex, dayIndex, dayOfInstant, safeTimeZone } from '../../shared/query/dates';
import type { ActionValue, Database, Page, PropertyDef, PropertyValue, RowRecord } from '../../shared/types';

/** A failure the person who built the automation can act on (shown in the run log). */
export class AutomationError extends Error {}

export function toRowRecord(page: Page): RowRecord {
  return {
    id: page.id,
    title: page.title,
    properties: page.properties || {},
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    lastEditedAt: page.lastEditedAt,
    lastEditedBy: page.lastEditedBy,
    rowNumber: page.rowNumber,
    sortKey: page.sortKey,
  };
}

export const pageUrl = (appUrl: string | undefined, page: Pick<Page, 'id' | 'workspaceId'>) => `${appUrl || ''}/w/${page.workspaceId}/p/${page.id}`;

/** Property types an action may write. */
const WRITABLE = new Set<PropertyDef['type']>([
  'title',
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'files',
  'checkbox',
  'url',
  'email',
  'phone',
  'relation',
]);

export function isWritableProperty(prop: PropertyDef): boolean {
  return WRITABLE.has(prop.type) && !READONLY_PROPERTY_TYPES.has(prop.type);
}

/** Which ActionValue kinds make sense for a property type (builder + validation). */
export function valueKindsFor(prop: PropertyDef): ActionValue['kind'][] {
  switch (prop.type) {
    case 'person':
      return ['literal', 'trigger_user', 'clear'];
    case 'date':
      return ['literal', 'now', 'today', 'clear'];
    case 'relation':
      return ['relation_add', 'trigger_page', 'literal', 'clear'];
    case 'title':
    case 'text':
      return ['literal', 'trigger_page', 'now', 'clear'];
    default:
      return ['literal', 'clear'];
  }
}

// ---------------------------------------------------------------------------
// Templates: {{title}}, {{url}}, {{user}}, {{today}}, {{body.field}}, {{Property name}}
// ---------------------------------------------------------------------------

export interface TemplateScope {
  page: Page | null;
  database: Database | null;
  appUrl?: string;
  timezone: string;
  now: Date;
  /** Display name of the person who caused the run. */
  actorName?: string | null;
  userName: (uid: string) => string;
  payload?: Record<string, unknown> | null;
}

const MAX_TEMPLATE_OUTPUT = 5000;

function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function scalarText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v).slice(0, 1000);
  } catch {
    return '';
  }
}

export function renderTemplate(text: string, scope: TemplateScope): string {
  const out = String(text || '').replace(/\{\{\s*([^{}]{1,100}?)\s*\}\}/g, (whole, rawKey: string) => {
    const key = rawKey.trim();
    const lower = key.toLowerCase();
    if (lower === 'title' || lower === 'page') return scope.page ? scope.page.title || 'Untitled' : '';
    if (lower === 'url' || lower === 'link') return scope.page ? pageUrl(scope.appUrl, scope.page) : '';
    if (lower === 'user') return scope.actorName || 'Someone';
    if (lower === 'today') return dayOfInstant(scope.now.getTime(), safeTimeZone(scope.timezone));
    if (lower === 'database') return scope.database?.title || '';
    if (lower.startsWith('body.')) return scalarText(readPath(scope.payload, key.slice(5)));
    if (scope.database && scope.page) {
      const prop = Object.values(scope.database.properties).find((p) => p.name.toLowerCase() === lower || p.id === key);
      if (prop) return valueToText(getRowValue(toRowRecord(scope.page), prop), prop, { userName: scope.userName });
    }
    return whole;
  });
  return out.slice(0, MAX_TEMPLATE_OUTPUT);
}

// ---------------------------------------------------------------------------
// ActionValue → stored value
// ---------------------------------------------------------------------------

export interface ValueScope extends TemplateScope {
  /** uid of the person who caused the run (null for automations, webhooks and schedules). */
  actorUid: string | null;
  /** The row that triggered the run (for trigger_page). */
  triggerPage: Page | null;
}

/** `undefined` = leave the property unchanged. */
export type Resolved = { kind: 'title'; value: string } | { kind: 'property'; value: PropertyValue } | undefined;

function union(current: unknown, add: string[], limit?: number): string[] {
  const merged = [...new Set([...asStringArray(current), ...add])];
  return limit && limit > 0 ? merged.slice(-limit) : merged;
}

/**
 * Resolve one action value for `prop`, given the row being written (`current`, null when the
 * row is being created). Throws AutomationError for values that can't be written.
 */
export function resolveActionValue(prop: PropertyDef | undefined, value: ActionValue, current: Page | null, scope: ValueScope): Resolved {
  if (!prop) throw new AutomationError('This action sets a property that no longer exists.');
  if (!isWritableProperty(prop)) throw new AutomationError(`“${prop.name}” is calculated and can’t be set by an automation.`);
  const existing = current ? (prop.type === 'title' ? current.title : current.properties?.[prop.id]) : undefined;
  const isTitle = prop.type === 'title';

  switch (value.kind) {
    case 'clear':
      if (isTitle) return { kind: 'title', value: '' };
      return { kind: 'property', value: prop.type === 'checkbox' ? false : null };

    case 'literal': {
      let raw: unknown = value.value;
      if (typeof raw === 'string' && (isTitle || prop.type === 'text' || prop.type === 'url' || prop.type === 'email' || prop.type === 'phone')) {
        raw = renderTemplate(raw, scope);
      }
      if (isTitle) return { kind: 'title', value: String(raw ?? '').trim().slice(0, 2000) };
      if (raw === null || raw === undefined || raw === '') return { kind: 'property', value: prop.type === 'checkbox' ? false : null };
      const clean = sanitizeValue(prop, raw);
      if (clean === undefined) throw new AutomationError(`“${prop.name}” can’t be set to that value.`);
      if ((prop.type === 'select' || prop.type === 'status') && clean !== null && !propertyOptions(prop).some((o) => o.id === clean)) {
        throw new AutomationError(`The option chosen for “${prop.name}” no longer exists.`);
      }
      if (prop.type === 'relation' && Array.isArray(clean) && prop.limit && prop.limit > 0) return { kind: 'property', value: clean.slice(-prop.limit) };
      return { kind: 'property', value: clean };
    }

    case 'trigger_user': {
      if (prop.type !== 'person') throw new AutomationError(`“${prop.name}” isn’t a person property.`);
      if (!scope.actorUid) return undefined;
      return { kind: 'property', value: prop.allowMultiple ? union(existing, [scope.actorUid]) : [scope.actorUid] };
    }

    case 'now': {
      const iso = scope.now.toISOString();
      if (prop.type === 'date') return { kind: 'property', value: { start: iso, end: null } };
      if (isTitle) return { kind: 'title', value: iso };
      if (prop.type === 'text') return { kind: 'property', value: iso };
      throw new AutomationError(`“${prop.name}” can’t be set to the current time.`);
    }

    case 'today': {
      if (prop.type !== 'date') throw new AutomationError(`“${prop.name}” isn’t a date property.`);
      const offset = Math.trunc(value.offsetDays || 0);
      const today = dayOfInstant(scope.now.getTime(), safeTimeZone(scope.timezone));
      return { kind: 'property', value: { start: dayFromIndex(dayIndex(today) + offset), end: null } };
    }

    case 'relation_add': {
      if (prop.type !== 'relation') throw new AutomationError(`“${prop.name}” isn’t a relation.`);
      const ids = (value.pageIds || []).filter((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id));
      return { kind: 'property', value: union(existing, ids, prop.limit) };
    }

    case 'trigger_page': {
      const page = scope.triggerPage;
      if (!page) return undefined;
      if (prop.type === 'relation') return { kind: 'property', value: union(existing, [page.id], prop.limit) };
      if (isTitle) return { kind: 'title', value: page.title || 'Untitled' };
      if (prop.type === 'text') return { kind: 'property', value: page.title || 'Untitled' };
      if (prop.type === 'url') return { kind: 'property', value: pageUrl(scope.appUrl, page) };
      throw new AutomationError(`“${prop.name}” can’t hold a page.`);
    }

    default:
      throw new AutomationError('Unknown value type.');
  }
}

/** Resolve a whole `values` map into a page patch (title + field-level properties). */
export function resolveValues(
  database: Database,
  values: Record<string, ActionValue> | undefined,
  current: Page | null,
  scope: ValueScope
): { title?: string; properties: Record<string, PropertyValue> } {
  const out: { title?: string; properties: Record<string, PropertyValue> } = { properties: {} };
  for (const [propertyId, value] of Object.entries(values || {})) {
    const prop = database.properties[propertyId];
    const resolved = resolveActionValue(prop, value, current, scope);
    if (!resolved) continue;
    if (resolved.kind === 'title') out.title = resolved.value;
    else out.properties[propertyId] = resolved.value;
  }
  return out;
}

/**
 * Initial values for a row created from a webhook body: keys matching a property's name or id
 * (case-insensitive) are sanitized into that property; "title"/"name" or the title property's
 * name fill the title.
 */
export function valuesFromPayload(database: Database, payload: Record<string, unknown> | null | undefined): { title?: string; properties: Record<string, PropertyValue> } {
  const out: { title?: string; properties: Record<string, PropertyValue> } = { properties: {} };
  if (!payload || typeof payload !== 'object') return out;
  const byKey = new Map<string, PropertyDef>();
  for (const prop of Object.values(database.properties)) {
    byKey.set(prop.id.toLowerCase(), prop);
    byKey.set(prop.name.toLowerCase(), prop);
  }
  for (const [key, raw] of Object.entries(payload).slice(0, 200)) {
    const lower = key.toLowerCase();
    const prop = byKey.get(lower) ?? (lower === 'title' || lower === 'name' ? database.properties[database.titlePropertyId] : undefined);
    if (!prop) continue;
    if (prop.type === 'title') {
      if (typeof raw === 'string' || typeof raw === 'number') out.title = String(raw).trim().slice(0, 2000);
      continue;
    }
    if (!isWritableProperty(prop)) continue;
    const clean = sanitizeValue(prop, raw);
    if (clean !== undefined) out.properties[prop.id] = clean;
  }
  return out;
}
