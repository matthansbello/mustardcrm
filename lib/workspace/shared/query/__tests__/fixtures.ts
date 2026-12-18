import type { FilterCondition, FilterGroup, FilterOperator, PropertyDef, PropertyValue, RowRecord, SelectOption } from '../../types';
import { makeContext, type QueryContext, type Schema } from '../context';

const opt = (id: string, name: string, color: SelectOption['color'] = 'default'): SelectOption => ({ id, name, color });

export const P = {
  title: { id: 'title', name: 'Name', type: 'title' },
  text: { id: 'notes', name: 'Notes', type: 'text' },
  url: { id: 'url', name: 'Website', type: 'url' },
  email: { id: 'email', name: 'Email', type: 'email' },
  phone: { id: 'phone', name: 'Phone', type: 'phone' },
  number: { id: 'amount', name: 'Amount', type: 'number', format: 'number' },
  money: { id: 'budget', name: 'Budget', type: 'number', format: 'currency', currency: 'NGN', decimals: 2 },
  select: {
    id: 'priority',
    name: 'Priority',
    type: 'select',
    options: [opt('p_high', 'High', 'red'), opt('p_med', 'Medium', 'yellow'), opt('p_low', 'Low', 'gray')],
  },
  multi: {
    id: 'tags',
    name: 'Tags',
    type: 'multi_select',
    options: [opt('t_a', 'Alpha', 'blue'), opt('t_b', 'Beta', 'green'), opt('t_c', 'Gamma', 'pink')],
  },
  status: {
    id: 'status',
    name: 'Status',
    type: 'status',
    groups: {
      todo: [opt('s_todo', 'Not started', 'gray')],
      inProgress: [opt('s_doing', 'In progress', 'blue'), opt('s_review', 'In review', 'purple')],
      complete: [opt('s_done', 'Done', 'green')],
    },
  },
  date: { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  dateTime: { id: 'meet', name: 'Meeting', type: 'date', includeTime: true, dateFormat: 'short' },
  person: { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true },
  files: { id: 'files', name: 'Files', type: 'files' },
  checkbox: { id: 'done', name: 'Done', type: 'checkbox' },
  createdTime: { id: 'created', name: 'Created', type: 'created_time' },
  editedTime: { id: 'edited', name: 'Edited', type: 'last_edited_time' },
  createdBy: { id: 'creator', name: 'Created by', type: 'created_by' },
  editedBy: { id: 'editor', name: 'Edited by', type: 'last_edited_by' },
  uid: { id: 'uid', name: 'ID', type: 'unique_id', prefix: 'TASK' },
  relation: { id: 'rel', name: 'Related', type: 'relation', targetDatabaseId: 'db2', twoWay: false },
  formula: { id: 'f', name: 'Formula', type: 'formula', expression: '1' },
} satisfies Record<string, PropertyDef>;

export const schema: Schema = Object.fromEntries(Object.values(P).map((p) => [p.id, p as PropertyDef]));

let seq = 0;

export interface RowInput {
  id?: string;
  title?: string;
  props?: Record<string, PropertyValue>;
  createdAt?: string;
  createdBy?: string;
  lastEditedAt?: string;
  lastEditedBy?: string;
  rowNumber?: number;
  sortKey?: string;
}

export function row(input: RowInput = {}): RowRecord {
  seq += 1;
  return {
    id: input.id ?? `r${seq}`,
    title: input.title ?? '',
    properties: input.props ?? {},
    createdAt: input.createdAt ?? '2026-01-01T10:00:00.000Z',
    createdBy: input.createdBy ?? 'u_ada',
    lastEditedAt: input.lastEditedAt ?? '2026-01-02T10:00:00.000Z',
    lastEditedBy: input.lastEditedBy ?? 'u_ada',
    rowNumber: input.rowNumber,
    sortKey: input.sortKey ?? 'a0',
  };
}

/** Fixed "now": 2026-03-15 12:00 in Lagos (11:00Z). */
export const NOW = new Date('2026-03-15T11:00:00.000Z');

const NAMES: Record<string, string> = { u_ada: 'Ada', u_bola: 'Bola', u_chidi: 'Chidi', u_zed: 'zed' };

export function ctx(overrides: Partial<QueryContext> = {}): QueryContext {
  return makeContext({ currentUserId: 'u_ada', now: NOW, userName: (uid) => NAMES[uid] ?? uid, ...overrides });
}

export function cond(propertyId: string, operator: FilterOperator, value?: unknown): FilterCondition {
  seq += 1;
  return { kind: 'condition', id: `c${seq}`, propertyId, operator, value };
}

export function and(...children: (FilterCondition | FilterGroup)[]): FilterGroup {
  seq += 1;
  return { kind: 'group', id: `g${seq}`, conjunction: 'and', children };
}

export function or(...children: (FilterCondition | FilterGroup)[]): FilterGroup {
  seq += 1;
  return { kind: 'group', id: `g${seq}`, conjunction: 'or', children };
}

export const ids = (rows: RowRecord[]) => rows.map((r) => r.id);
