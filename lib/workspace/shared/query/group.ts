/**
 * Grouping for board columns and grouped table/list views.
 *
 * Rows keep their input order inside each group, so sort before grouping.
 */
import type { Color, PropertyDef, RowRecord } from '../types';
import { displayName, type QueryContext } from './context';
import { textCollator } from './sort';
import { type StatusGroupKey, asStringArray, getRowValue, isEmptyValue, knownOptionIds, optionsOf, statusGroupOf, valueToText } from './values';

/** Key of the "No <property>" group. */
export const EMPTY_GROUP_KEY = '__empty__';
export const CHECKED_GROUP_KEY = 'checked';
export const UNCHECKED_GROUP_KEY = 'unchecked';

export interface RowGroup {
  /** Option id, uid, `checked` / `unchecked`, plain-text value, or `__empty__`. */
  key: string;
  label: string;
  color?: Color;
  /** For status properties: the status group the option belongs to. */
  statusGroup?: StatusGroupKey;
  rows: RowRecord[];
}

export interface GroupOptions {
  /** Drop groups that have no rows (including the "No <property>" group). */
  hideEmpty?: boolean;
  /** Group keys in the user's order; groups not listed follow in their default order. */
  order?: string[];
}

/** Property types with first-class grouping (board columns). */
export function isGroupable(prop: PropertyDef): boolean {
  return ['select', 'status', 'multi_select', 'person', 'created_by', 'last_edited_by', 'checkbox'].includes(prop.type);
}

/**
 * Groups rows by a property.
 * - select / status: one group per option in schema order (status: todo → inProgress →
 *   complete), then rows without a (known) option in the `__empty__` group "No <name>",
 *   which comes *first*, as in Notion.
 * - multi_select: a row appears in each of its options' groups.
 * - person / created_by / last_edited_by: one group per uid seen, by display name.
 * - checkbox: `checked`, then `unchecked`; no empty group.
 * - any other type: one group per distinct plain-text value (natural order) + empty group.
 * Every option group is returned even when it has no rows, unless `hideEmpty`.
 */
export function groupRows(rows: RowRecord[], prop: PropertyDef, ctx: QueryContext, opts: GroupOptions = {}): RowGroup[] {
  const groups = buildGroups(rows, prop, ctx);
  const visible = opts.hideEmpty ? groups.filter((g) => g.rows.length > 0) : groups;
  return applyOrder(visible, opts.order);
}

function emptyGroup(prop: PropertyDef): RowGroup {
  return { key: EMPTY_GROUP_KEY, label: `No ${prop.name}`, rows: [] };
}

function buildGroups(rows: RowRecord[], prop: PropertyDef, ctx: QueryContext): RowGroup[] {
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select': {
      const empty = emptyGroup(prop);
      const byId = new Map<string, RowGroup>();
      const groups: RowGroup[] = [empty];
      for (const o of optionsOf(prop)) {
        const g: RowGroup = { key: o.id, label: o.name, color: o.color, rows: [] };
        if (prop.type === 'status') g.statusGroup = statusGroupOf(prop, o.id) ?? undefined;
        byId.set(o.id, g);
        groups.push(g);
      }
      for (const row of rows) {
        const ids = knownOptionIds(getRowValue(row, prop), prop);
        // select/status hold a single option; multi_select lists each once.
        const unique = prop.type === 'multi_select' ? [...new Set(ids)] : ids.slice(0, 1);
        if (unique.length === 0) empty.rows.push(row);
        for (const id of unique) byId.get(id)?.rows.push(row);
      }
      return groups;
    }
    case 'person':
    case 'created_by':
    case 'last_edited_by': {
      const empty = emptyGroup(prop);
      const byUid = new Map<string, RowGroup>();
      for (const row of rows) {
        const uids = [...new Set(asStringArray(getRowValue(row, prop)))];
        if (uids.length === 0) empty.rows.push(row);
        for (const uid of uids) {
          let g = byUid.get(uid);
          if (!g) {
            g = { key: uid, label: displayName(uid, ctx), rows: [] };
            byUid.set(uid, g);
          }
          g.rows.push(row);
        }
      }
      const people = [...byUid.values()].sort((a, b) => textCollator.compare(a.label, b.label) || (a.key < b.key ? -1 : 1));
      return [empty, ...people];
    }
    case 'checkbox': {
      const checked: RowGroup = { key: CHECKED_GROUP_KEY, label: 'Checked', rows: [] };
      const unchecked: RowGroup = { key: UNCHECKED_GROUP_KEY, label: 'Unchecked', rows: [] };
      for (const row of rows) (getRowValue(row, prop) === true ? checked : unchecked).rows.push(row);
      return [checked, unchecked];
    }
    default: {
      const empty = emptyGroup(prop);
      const byText = new Map<string, RowGroup>();
      for (const row of rows) {
        const v = getRowValue(row, prop);
        const text = isEmptyValue(v, prop) ? '' : valueToText(v, prop, ctx).trim();
        if (!text) {
          empty.rows.push(row);
          continue;
        }
        let g = byText.get(text);
        if (!g) {
          g = { key: text, label: text, rows: [] };
          byText.set(text, g);
        }
        g.rows.push(row);
      }
      return [empty, ...[...byText.values()].sort((a, b) => textCollator.compare(a.label, b.label))];
    }
  }
}

function applyOrder(groups: RowGroup[], order: string[] | undefined): RowGroup[] {
  if (!order || order.length === 0) return groups;
  const rank = new Map<string, number>();
  order.forEach((key, i) => {
    if (!rank.has(key)) rank.set(key, i);
  });
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => {
      const ra = rank.get(a.g.key);
      const rb = rank.get(b.g.key);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.i - b.i;
    })
    .map(({ g }) => g);
}
