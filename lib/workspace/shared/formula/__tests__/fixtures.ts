import type { PropertyDef, PropertyValue, RowRecord, SelectOption } from '../../types';
import {
  checkFormula,
  evaluateExpression,
  formulaValueToPropertyText,
  type FormulaEnv,
  type FormulaResult,
  type FormulaValue,
  type Schema,
} from '../index';

const opt = (id: string, name: string): SelectOption => ({ id, name, color: 'default' });

/** A database schema covering every property type. */
export const P = {
  title: { id: 'title', name: 'Name', type: 'title' },
  notes: { id: 'notes', name: 'Notes', type: 'text' },
  url: { id: 'url', name: 'Website', type: 'url' },
  email: { id: 'email', name: 'Email', type: 'email' },
  phone: { id: 'phone', name: 'Phone', type: 'phone' },
  price: { id: 'price', name: 'Price', type: 'number', format: 'number' },
  qty: { id: 'qty', name: 'Qty', type: 'number', format: 'number' },
  empty: { id: 'blank', name: 'Blank number', type: 'number', format: 'number' },
  priority: { id: 'priority', name: 'Priority', type: 'select', options: [opt('p_high', 'High'), opt('p_low', 'Low')] },
  tags: { id: 'tags', name: 'Tags', type: 'multi_select', options: [opt('t_a', 'Alpha'), opt('t_b', 'Beta'), opt('t_c', 'Gamma')] },
  status: {
    id: 'status',
    name: 'Status',
    type: 'status',
    groups: { todo: [opt('s_todo', 'Not started')], inProgress: [opt('s_doing', 'In progress')], complete: [opt('s_done', 'Done')] },
  },
  due: { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  meet: { id: 'meet', name: 'Meeting', type: 'date', includeTime: true, dateFormat: 'short' },
  sprint: { id: 'sprint', name: 'Sprint', type: 'date', includeTime: false, dateFormat: 'short' },
  owner: { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true },
  files: { id: 'files', name: 'Files', type: 'files' },
  done: { id: 'done', name: 'Done', type: 'checkbox' },
  created: { id: 'created', name: 'Created', type: 'created_time' },
  edited: { id: 'edited', name: 'Edited', type: 'last_edited_time' },
  creator: { id: 'creator', name: 'Created by', type: 'created_by' },
  editor: { id: 'editor', name: 'Edited by', type: 'last_edited_by' },
  uid: { id: 'uid', name: 'ID', type: 'unique_id', prefix: 'TASK' },
  rel: { id: 'rel', name: 'Related', type: 'relation', targetDatabaseId: 'db2', twoWay: false },
  hours: { id: 'hours', name: 'Hours', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'x', aggregation: 'sum' },
  latest: { id: 'latest', name: 'Latest', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'x', aggregation: 'latest' },
  total: { id: 'total', name: 'Total', type: 'formula', expression: 'prop("Price") * prop("Qty")' },
  label: { id: 'label', name: 'Label', type: 'formula', expression: 'prop("Name") + ": " + format(prop("Total"))' },
} satisfies Record<string, PropertyDef>;

export const schema: Schema = Object.fromEntries(Object.values(P).map((p) => [p.id, p as PropertyDef]));

export function makeRow(props: Record<string, PropertyValue> = {}, extra: Partial<RowRecord> = {}): RowRecord {
  return {
    id: 'row_1',
    title: 'Widget',
    properties: props,
    createdAt: '2026-01-01T10:00:00.000Z',
    createdBy: 'u_ada',
    lastEditedAt: '2026-01-02T10:00:00.000Z',
    lastEditedBy: 'u_bola',
    rowNumber: 7,
    sortKey: 'a0',
    ...extra,
  };
}

export const ROW_PROPS: Record<string, PropertyValue> = {
  notes: 'Some notes',
  url: 'https://mustard.ng',
  email: 'hi@mustard.ng',
  phone: '+2348012345678',
  price: 2.5,
  qty: 4,
  priority: 'p_high',
  tags: ['t_a', 't_c', 'deleted'],
  status: 's_doing',
  due: { start: '2026-03-20' },
  meet: { start: '2026-03-15T14:30:00Z' },
  sprint: { start: '2026-03-02', end: '2026-03-13' },
  owner: ['u_ada', 'u_bola'],
  files: [{ name: 'spec.pdf', url: 'https://x/spec.pdf' }],
  done: true,
  rel: ['pg_1', 'pg_2'],
};

/** Fixed "now": 2026-03-15 12:00 in Lagos (11:00Z), a Sunday. */
export const NOW = new Date('2026-03-15T11:00:00.000Z');

const NAMES: Record<string, string> = { u_ada: 'Ada', u_bola: 'Bola' };
const EMAILS: Record<string, string> = { u_ada: 'ada@mustard.ng', u_bola: 'bola@mustard.ng' };
const TITLES: Record<string, string> = { pg_1: 'Alpha page', pg_2: 'Beta page' };

export function env(overrides: Partial<FormulaEnv> = {}): FormulaEnv {
  return {
    row: makeRow(ROW_PROPS),
    schema,
    now: NOW,
    timezone: 'Africa/Lagos',
    userName: (uid) => NAMES[uid] ?? uid,
    userEmail: (uid) => EMAILS[uid] ?? '',
    pageTitle: (id) => TITLES[id] ?? id,
    ...overrides,
  };
}

/** Evaluates and returns the value, failing loudly on errors. */
export function run(expression: string, overrides: Partial<FormulaEnv> = {}): FormulaValue {
  const r = evaluateExpression(expression, env(overrides));
  if (!r.ok) throw new Error(`${expression}: ${r.error}`);
  return r.value;
}

export function result(expression: string, overrides: Partial<FormulaEnv> = {}): FormulaResult {
  return evaluateExpression(expression, env(overrides));
}

/** Evaluates and renders as display text. */
export function text(expression: string, overrides: Partial<FormulaEnv> = {}): string {
  const e = env(overrides);
  return formulaValueToPropertyText(run(expression, overrides), { timezone: e.timezone, userName: e.userName, pageTitle: e.pageTitle });
}

/** Error messages from a failed evaluation (parse/type/runtime). */
export function errorOf(expression: string, overrides: Partial<FormulaEnv> = {}): string {
  const r = result(expression, overrides);
  if (r.ok) throw new Error(`${expression}: expected an error but got ${JSON.stringify(r.value)}`);
  return r.error;
}

/** Static type as a string. */
export function typeOf(expression: string, s: Schema = schema): string {
  const r = checkFormula(expression, s);
  if (r.errors.length) throw new Error(`${expression}: ${r.errors.map((e) => e.message).join('; ')}`);
  const t = r.type;
  return t.kind === 'list' ? `list<${t.of.kind === 'list' ? 'list' : t.of.kind}>` : t.kind;
}

/** Type errors as `[message, sourceSlice]` pairs. */
export function typeErrors(expression: string, s: Schema = schema, propertyId?: string): [string, string][] {
  return checkFormula(expression, s, propertyId).errors.map((e) => [e.message, expression.slice(e.start, e.end)]);
}

/** Calendar date a date value falls on in a zone: YYYY-MM-DD HH:mm. */
export function wall(v: FormulaValue, tz = 'Africa/Lagos'): string {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.type !== 'date') throw new Error(`not a date: ${JSON.stringify(v)}`);
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(v.start)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
