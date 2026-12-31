/**
 * "Generate" features (notionprd.md §9.2.4): a database from a description, rows from text,
 * a formula from plain English. Framework-free (prompt building, output schemas, validation
 * and conversion), so the Next routes stay thin and everything here is unit-tested with the
 * fake provider.
 *
 * Rules shared by all three:
 *  - workspace content (a database schema, pasted text) only ever reaches the model inside
 *    dataBlock(); the user's own request is the instruction;
 *  - model output is never trusted: it is parsed with zod, then normalised against the real
 *    schema (unknown properties, options and people are dropped, never invented).
 */
import { z } from 'zod';
import { checkFormula, FORMULA_FUNCTIONS } from '../../shared/formula';
import { todayIn } from '../../shared/query/filter';
import { dayIndex } from '../../shared/query/dates';
import type { TemplateDefinition, TplBlock, TplOption, TplProperty, TplValue, TplView } from '../../shared/templates/types';
import type { Color, Database, PropertyDef, PropertyType, SelectOption, WorkspaceMember } from '../../shared/types';
import { dataBlock, systemPrompt } from './prompts';
import { AiOutputError, type AiProvider, type AiUsage } from './provider';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const norm = (s: string) => s.trim().toLowerCase();
const COLORS: Color[] = ['blue', 'green', 'yellow', 'orange', 'red', 'purple', 'pink', 'brown', 'gray'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Today is 2026-12-30 (Wednesday) in Africa/Lagos." — for resolving relative dates. */
export function todayLine(now: Date, timezone: string): string {
  const day = todayIn({ now, timezone });
  const weekday = WEEKDAY[new Date(`${day}T12:00:00Z`).getUTCDay()];
  return `Today is ${day} (${weekday}) in the ${timezone} time zone. Weeks start on Monday.`;
}

/** Plain schema description for a prompt: names, types and option names only (never rows). */
export function describeProperties(props: PropertyDef[]): string {
  return props
    .map((p) => {
      let extra = '';
      const options = optionsOf(p);
      if (options.length) extra = ` options: ${options.map((o) => JSON.stringify(o.name)).join(', ')}`;
      if (p.type === 'formula' && p.resultType) extra = ` (formula returning ${p.resultType})`;
      return `- ${JSON.stringify(p.name)}: ${p.type}${extra}`;
    })
    .join('\n');
}

/** Options of a select, multi-select or status property (status: all groups, in order). */
export function optionsOf(p: PropertyDef): SelectOption[] {
  if (p.type === 'select' || p.type === 'multi_select') return p.options ?? [];
  if (p.type === 'status') return [...(p.groups?.todo ?? []), ...(p.groups?.inProgress ?? []), ...(p.groups?.complete ?? [])];
  return [];
}

function orderedProps(db: Pick<Database, 'properties' | 'propertyOrder'>): PropertyDef[] {
  const seen = new Set<string>();
  const out: PropertyDef[] = [];
  for (const id of [...(db.propertyOrder ?? []), ...Object.keys(db.properties)]) {
    const p = db.properties[id];
    if (p && !seen.has(id)) {
      seen.add(id);
      out.push(p);
    }
  }
  return out;
}

const valueSchema = z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(30), z.null()]);

// ---------------------------------------------------------------------------
// 1. Database from a description
// ---------------------------------------------------------------------------

/** Property types AI may propose. Relations, rollups, formulas, buttons and AI autofill need setup a person should do. */
export const GENERATED_PROPERTY_TYPES = [
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'checkbox',
  'url',
  'email',
  'phone',
  'files',
  'created_time',
  'created_by',
  'last_edited_time',
  'last_edited_by',
] as const satisfies readonly PropertyType[];
type GeneratedType = (typeof GENERATED_PROPERTY_TYPES)[number];

export const GENERATED_VIEW_TYPES = ['table', 'board', 'list', 'calendar', 'timeline', 'gallery'] as const;

export const MAX_GENERATED_PROPERTIES = 20;
export const MAX_GENERATED_VIEWS = 6;
export const MAX_GENERATED_SAMPLE_ROWS = 10;

/**
 * What the model returns, and what the client previews and sends back to create. The same
 * schema validates the confirm request, then normalizeDatabaseProposal re-applies every rule.
 */
export const databaseProposalSchema = z.object({
  title: z.string().trim().min(1).max(120),
  icon: z.string().max(16).optional().nullable(),
  description: z.string().max(600).optional().nullable(),
  titleName: z.string().trim().max(60).optional().nullable(),
  properties: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        type: z.string().max(40),
        options: z.array(z.string().trim().min(1).max(60)).max(30).optional().nullable(),
      })
    )
    .max(40),
  views: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        type: z.string().max(40),
        groupBy: z.string().max(60).optional().nullable(),
        dateProperty: z.string().max(60).optional().nullable(),
      })
    )
    .max(12),
  rows: z
    .array(z.object({ title: z.string().trim().max(200), values: z.record(z.string().max(60), valueSchema).optional().nullable() }))
    .max(30),
});
export type DatabaseProposalInput = z.infer<typeof databaseProposalSchema>;

export interface DatabaseProposal {
  title: string;
  icon: string;
  description: string;
  titleName: string;
  properties: { name: string; type: GeneratedType; options?: string[] }[];
  views: { name: string; type: (typeof GENERATED_VIEW_TYPES)[number]; groupBy?: string; dateProperty?: string }[];
  rows: { title: string; values: Record<string, string | number | boolean | string[]> }[];
}

const EMOJI = /\p{Extended_Pictographic}/u;
const GROUPABLE: GeneratedType[] = ['select', 'status', 'multi_select', 'person', 'checkbox', 'date'];
const DATE_LIKE: GeneratedType[] = ['date', 'created_time', 'last_edited_time'];
const SETTABLE: GeneratedType[] = ['text', 'number', 'select', 'multi_select', 'status', 'date', 'person', 'checkbox', 'url', 'email', 'phone'];

/** Clean a proposal: valid types only, unique names, real options, views that can render, sample values that fit. */
export function normalizeDatabaseProposal(input: DatabaseProposalInput): DatabaseProposal {
  const titleName = (input.titleName || 'Name').trim().slice(0, 60) || 'Name';
  const used = new Set([norm(titleName)]);
  const properties: DatabaseProposal['properties'] = [];
  for (const p of input.properties) {
    if (properties.length >= MAX_GENERATED_PROPERTIES) break;
    let type = (GENERATED_PROPERTY_TYPES as readonly string[]).includes(p.type) ? (p.type as GeneratedType) : null;
    if (!type) continue;
    const name = p.name.trim();
    if (used.has(norm(name))) continue;
    let options: string[] | undefined;
    if (type === 'select' || type === 'multi_select' || type === 'status') {
      const seen = new Set<string>();
      options = (p.options ?? []).map((o) => o.trim()).filter((o) => o && !seen.has(norm(o)) && seen.add(norm(o))).slice(0, 20);
      if (type === 'status' && options.length < 2) type = options.length ? 'select' : 'text';
      if ((type === 'select' || type === 'multi_select') && options.length === 0) type = 'text';
      if (type === 'text') options = undefined;
    }
    used.add(norm(name));
    properties.push({ name, type, ...(options ? { options } : {}) });
  }
  const byName = new Map(properties.map((p) => [norm(p.name), p]));

  const views: DatabaseProposal['views'] = [];
  const viewNames = new Set<string>();
  for (const v of input.views) {
    if (views.length >= MAX_GENERATED_VIEWS) break;
    let type = (GENERATED_VIEW_TYPES as readonly string[]).includes(v.type) ? (v.type as DatabaseProposal['views'][number]['type']) : 'table';
    const view: DatabaseProposal['views'][number] = { name: v.name.trim(), type };
    if (type === 'board') {
      const g = (v.groupBy && byName.get(norm(v.groupBy))) || properties.find((p) => p.type === 'status' || p.type === 'select');
      if (g && GROUPABLE.includes(g.type)) view.groupBy = g.name;
      else type = view.type = 'table';
    }
    if (type === 'calendar' || type === 'timeline') {
      const d = (v.dateProperty && byName.get(norm(v.dateProperty))) || properties.find((p) => p.type === 'date');
      if (d && DATE_LIKE.includes(d.type)) view.dateProperty = d.name;
      else type = view.type = 'table';
    }
    if (viewNames.has(norm(view.name))) continue;
    viewNames.add(norm(view.name));
    views.push(view);
  }
  if (!views.some((v) => v.type === 'table')) views.unshift({ name: viewNames.has('table') ? 'All' : 'Table', type: 'table' });
  views.splice(MAX_GENERATED_VIEWS);

  const rows: DatabaseProposal['rows'] = [];
  for (const r of input.rows) {
    if (rows.length >= MAX_GENERATED_SAMPLE_ROWS) break;
    const title = r.title.trim();
    if (!title) continue;
    const values: DatabaseProposal['rows'][number]['values'] = {};
    for (const [key, raw] of Object.entries(r.values ?? {})) {
      const p = byName.get(norm(key));
      if (!p || !SETTABLE.includes(p.type) || raw === null) continue;
      const v = coerceSampleValue(p, raw);
      if (v !== undefined) values[p.name] = v;
    }
    rows.push({ title, values });
  }

  const icon = input.icon && EMOJI.test(input.icon) ? [...input.icon.trim()].slice(0, 2).join('') : '🗂️';
  return { title: input.title.trim(), icon, description: (input.description ?? '').trim().slice(0, 600), titleName, properties, views, rows };
}

function coerceSampleValue(p: DatabaseProposal['properties'][number], raw: string | number | boolean | string[]): string | number | boolean | string[] | undefined {
  const asText = Array.isArray(raw) ? raw.join(', ') : String(raw);
  switch (p.type) {
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return asText.slice(0, 2000);
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,\s₦$€£]/g, ''));
      return Number.isFinite(n) ? n : undefined;
    }
    case 'checkbox':
      return typeof raw === 'boolean' ? raw : ['true', 'yes', '1', 'x', 'done'].includes(norm(asText));
    case 'select':
    case 'status': {
      const o = p.options?.find((x) => norm(x) === norm(asText));
      return o;
    }
    case 'multi_select': {
      const list = Array.isArray(raw) ? raw : String(raw).split(',');
      const out = list.map((s) => p.options?.find((x) => norm(x) === norm(s))).filter((x): x is string => !!x);
      return out.length ? [...new Set(out)] : undefined;
    }
    case 'date':
      return ISO_DAY.test(asText) ? asText : undefined;
    case 'person':
      return norm(asText) === 'me' ? 'me' : undefined;
    default:
      return undefined;
  }
}

export function databasePrompt(description: string, now: Date, timezone: string) {
  return {
    system: systemPrompt(
      [
        'You design databases for a Notion-style workspace from a short description.',
        'Return JSON only, matching this shape:',
        '{"title": string, "icon": one emoji, "description": one sentence, "titleName": name of the title column,',
        ' "properties": [{"name": string, "type": one of ' + GENERATED_PROPERTY_TYPES.join('|') + ', "options": [string] for select, multi_select and status}],',
        ' "views": [{"name": string, "type": one of ' + GENERATED_VIEW_TYPES.join('|') + ', "groupBy": property name (board), "dateProperty": property name (calendar, timeline)}],',
        ' "rows": [{"title": string, "values": {propertyName: value}}]}',
        `Propose 4 to 10 useful properties (at most ${MAX_GENERATED_PROPERTIES}), 1 to 4 views (always include a table) and 3 to 5 realistic sample rows.`,
        'Status options go from not started to done (e.g. "Not started", "In progress", "Done"). Do not include the title column in properties.',
        'Sample values: select/status use one option name, multi_select a list of option names, dates YYYY-MM-DD, person only "me", checkbox true/false, number a number.',
        'Write names in the same language as the description.',
        todayLine(now, timezone),
      ].join('\n')
    ),
    message: `Design a database for: ${description.trim()}`,
  };
}

/** Turn a normalised proposal into a one-page template: a page holding the inline database. */
export function proposalToTemplate(p: DatabaseProposal, opts: { now: Date; timezone: string }): TemplateDefinition {
  const today = dayIndex(todayIn({ now: opts.now, timezone: opts.timezone }));
  const keyOf = new Map<string, string>();
  const optionKeys = new Map<string, Map<string, string>>();
  let n = 0;
  const properties: TplProperty[] = p.properties.map((prop, i) => {
    const key = `p${i + 1}`;
    keyOf.set(norm(prop.name), key);
    const opts = new Map<string, string>();
    const options: TplOption[] = (prop.options ?? []).map((name) => {
      const k = `o${++n}`;
      opts.set(norm(name), k);
      return { key: k, name, color: COLORS[(n - 1) % COLORS.length] };
    });
    optionKeys.set(key, opts);
    switch (prop.type) {
      case 'select':
      case 'multi_select':
        return { key, name: prop.name, type: prop.type, options };
      case 'status': {
        const [first, ...rest] = options;
        const last = rest.pop()!;
        return { key, name: prop.name, type: 'status', groups: { todo: [{ ...first, color: 'gray' }], inProgress: rest, complete: [{ ...last, color: 'green' }] } };
      }
      case 'number':
        return { key, name: prop.name, type: 'number' };
      case 'date':
        return { key, name: prop.name, type: 'date' };
      case 'person':
        return { key, name: prop.name, type: 'person' };
      default:
        return { key, name: prop.name, type: prop.type } as TplProperty;
    }
  });
  const ref = (name: string | undefined) => (name ? keyOf.get(norm(name)) : undefined);

  const views: TplView[] = p.views.map((v) => {
    const view: TplView = { name: v.name, type: v.type };
    if (v.type === 'board') view.groupBy = ref(v.groupBy);
    if (v.type === 'calendar') view.calendar = { date: ref(v.dateProperty)! };
    if (v.type === 'timeline') view.timeline = { start: ref(v.dateProperty)!, zoom: 'week' };
    if (v.type === 'gallery') view.gallery = { cardPreview: 'content', cardSize: 'medium' };
    return view;
  });

  const rows = p.rows.map((r) => {
    const values: Record<string, TplValue> = {};
    for (const [name, v] of Object.entries(r.values)) {
      const key = ref(name);
      const prop = p.properties.find((x) => norm(x.name) === norm(name));
      if (!key || !prop) continue;
      const opts = optionKeys.get(key)!;
      if (prop.type === 'select' || prop.type === 'status') {
        const k = opts.get(norm(String(v)));
        if (k) values[key] = k;
      } else if (prop.type === 'multi_select') {
        const ks = (Array.isArray(v) ? v : [String(v)]).map((s) => opts.get(norm(s))).filter((k): k is string => !!k);
        if (ks.length) values[key] = ks;
      } else if (prop.type === 'date') {
        if (typeof v === 'string' && ISO_DAY.test(v)) values[key] = { offsetDays: dayIndex(v) - today };
      } else if (prop.type === 'person') {
        if (v === 'me') values[key] = ['me'];
      } else if (prop.type === 'number') {
        if (typeof v === 'number') values[key] = v;
      } else if (prop.type === 'checkbox') {
        values[key] = v === true;
      } else if (typeof v === 'string') {
        values[key] = v;
      }
    }
    return { title: r.title, values };
  });

  const content: TplBlock[] = [];
  if (p.description) content.push({ type: 'paragraph', text: p.description });
  content.push({ type: 'database', database: 'db' });

  return {
    id: 'ai-generated-database',
    name: p.title,
    description: p.description || 'Generated with AI',
    icon: p.icon,
    category: 'projects',
    version: 1,
    root: {
      kind: 'page',
      key: 'root',
      title: p.title,
      icon: p.icon,
      content,
      children: [{ kind: 'database', key: 'db', inline: true, title: p.title, icon: p.icon, titleName: p.titleName, properties, views, rows }],
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Rows from text or a pasted list
// ---------------------------------------------------------------------------

export const MAX_GENERATED_ROWS = 100;

export const generatedRowsSchema = z.object({
  rows: z.array(z.object({ title: z.string().max(2000), values: z.record(z.string().max(120), valueSchema).optional().nullable() })).max(200),
});

/** Types a generated row may set. Relations would reach into other databases; computed types aren't stored. */
const ROW_SETTABLE: PropertyType[] = ['text', 'number', 'select', 'multi_select', 'status', 'date', 'person', 'checkbox', 'url', 'email', 'phone'];

export function rowsPrompt(database: Pick<Database, 'title' | 'properties' | 'propertyOrder'>, text: string, now: Date, timezone: string) {
  const props = orderedProps(database).filter((p) => p.type === 'title' || ROW_SETTABLE.includes(p.type));
  const title = props.find((p) => p.type === 'title');
  return {
    system: systemPrompt(
      [
        'You turn text into database rows. Return JSON only: {"rows": [{"title": string, "values": {propertyName: value}}]}.',
        `"title" fills the title column${title ? ` (${JSON.stringify(title.name)})` : ''}. Use property names exactly as given in the schema.`,
        'select/status: one of the listed option names; multi_select: a list of option names; date: YYYY-MM-DD; number: a number;',
        'checkbox: true/false; person: the person\'s name or email as written in the text. Leave out values the text does not give.',
        `One row per item in the text, at most ${MAX_GENERATED_ROWS}. Do not invent items.`,
        todayLine(now, timezone),
      ].join('\n')
    ),
    message: [
      'Create rows for this database from the text below.',
      dataBlock('schema', `Database: ${database.title || 'Untitled'}\n${describeProperties(props)}`),
      dataBlock('text', text, 40_000),
    ].join('\n\n'),
  };
}

export interface RowsConversion {
  rows: { title: string; properties: Record<string, unknown> }[];
  /** Human-readable notes about values that were dropped. */
  skipped: string[];
}

/**
 * Map generated rows onto the real schema: names → ids, option names → option ids, people
 * by name/email → uids. Anything that doesn't match is dropped (and reported), never created.
 */
export function convertGeneratedRows(
  database: Pick<Database, 'properties' | 'propertyOrder'>,
  rows: z.infer<typeof generatedRowsSchema>['rows'],
  members: Pick<WorkspaceMember, 'uid' | 'displayName' | 'email' | 'status'>[]
): RowsConversion {
  const props = orderedProps(database);
  const byName = new Map(props.map((p) => [norm(p.name), p]));
  const skipped = new Set<string>();
  const out: RowsConversion['rows'] = [];
  for (const r of rows.slice(0, MAX_GENERATED_ROWS)) {
    const properties: Record<string, unknown> = {};
    let title = r.title.trim();
    for (const [name, raw] of Object.entries(r.values ?? {})) {
      const p = byName.get(norm(name));
      if (!p) {
        skipped.add(`Unknown property “${name}”`);
        continue;
      }
      if (raw === null) continue;
      if (p.type === 'title') {
        if (!title) title = String(raw);
        continue;
      }
      if (!ROW_SETTABLE.includes(p.type)) {
        skipped.add(`“${p.name}” can't be filled by AI`);
        continue;
      }
      const v = convertRowValue(p, raw, members);
      if (v === undefined) skipped.add(`Some “${p.name}” values didn't match`);
      else properties[p.id] = v;
    }
    if (!title && !Object.keys(properties).length) continue;
    out.push({ title: title.slice(0, 2000), properties });
  }
  return { rows: out, skipped: [...skipped] };
}

function convertRowValue(p: PropertyDef, raw: string | number | boolean | string[], members: Pick<WorkspaceMember, 'uid' | 'displayName' | 'email' | 'status'>[]): unknown {
  const list = Array.isArray(raw) ? raw : [String(raw)];
  const text = Array.isArray(raw) ? raw.join(', ') : String(raw);
  switch (p.type) {
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return text.slice(0, 2000);
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(text.replace(/[,\s₦$€£]/g, ''));
      return Number.isFinite(n) ? n : undefined;
    }
    case 'checkbox':
      return typeof raw === 'boolean' ? raw : ['true', 'yes', '1', 'x', 'done', 'checked'].includes(norm(text));
    case 'select':
    case 'status':
      return optionsOf(p).find((o) => norm(o.name) === norm(text))?.id;
    case 'multi_select': {
      const ids = (Array.isArray(raw) ? raw : text.split(',')).map((s) => optionsOf(p).find((o) => norm(o.name) === norm(s))?.id).filter((x): x is string => !!x);
      return ids.length ? [...new Set(ids)] : undefined;
    }
    case 'date':
      return ISO_DAY.test(text) || ISO_DATE_TIME.test(text) ? { start: text, end: null } : undefined;
    case 'person': {
      const active = members.filter((m) => m.status === 'active');
      const uids = list
        .map((s) => norm(s))
        .map((s) => active.find((m) => norm(m.email) === s || norm(m.displayName) === s)?.uid)
        .filter((x): x is string => !!x);
      return uids.length ? [...new Set(uids)] : undefined;
    }
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// 3. Formula from plain English
// ---------------------------------------------------------------------------

export const generatedFormulaSchema = z.object({
  expression: z.string().trim().min(1).max(4000),
  explanation: z.string().max(600).optional().nullable(),
});

/** Compact language reference for the model (from the formula engine's own function table). */
export function formulaReference(): string {
  const byCat = new Map<string, string[]>();
  for (const f of FORMULA_FUNCTIONS) byCat.set(f.category, [...(byCat.get(f.category) ?? []), f.signature]);
  return [
    'Formula language (Notion-style): prop("Name") reads a property; literals: numbers, "text", true/false, [lists].',
    'Operators: + - * / % ^, == != > >= < <=, and, or, not, condition ? a : b. Method calls work: prop("Due").dateAdd(1, "days").',
    'let(name, value, expr); lambdas in map/filter/find/some/every use `current` and `index`. Dates come from properties, now(), today(), parseDate().',
    ...[...byCat].map(([cat, sigs]) => `${cat}: ${sigs.join('; ')}`),
  ].join('\n');
}

export function formulaPrompt(schema: Record<string, PropertyDef>, propertyId: string | null, request: string, previous?: { expression: string; error: string }) {
  const props = Object.values(schema).filter((p) => p.id !== propertyId && p.type !== 'button');
  return {
    system: systemPrompt(
      [
        'You write formulas for a database property. Return JSON only: {"expression": string, "explanation": one short sentence}.',
        'Use only the functions listed and only the properties in the schema, referenced as prop("Exact name").',
        formulaReference(),
      ].join('\n\n')
    ),
    message: [
      `Write a formula that: ${request.trim()}`,
      dataBlock('schema', describeProperties(props)),
      previous ? `Your previous answer ${JSON.stringify(previous.expression)} failed the type checker with: ${previous.error}\nFix it.` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

export interface FormulaGeneration {
  expression: string;
  explanation: string;
  resultType: string | null;
  attempts: number;
  usages: AiUsage[];
}

/**
 * Ask for a formula and type-check it against the schema; on failure retry once, feeding back
 * the checker's error. Only a checked expression is ever returned.
 */
export async function generateFormula(
  provider: AiProvider,
  input: { schema: Record<string, PropertyDef>; propertyId: string | null; request: string; signal?: AbortSignal },
  maxAttempts = 2
): Promise<FormulaGeneration> {
  const usages: AiUsage[] = [];
  let previous: { expression: string; error: string } | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const prompt = formulaPrompt(input.schema, input.propertyId, input.request, previous);
    let value: z.infer<typeof generatedFormulaSchema>;
    try {
      const res = await provider.generateObject(
        { tier: 'smart', system: prompt.system, messages: [{ role: 'user', text: prompt.message }], temperature: 0.2, signal: input.signal },
        generatedFormulaSchema
      );
      usages.push(res.usage);
      value = res.value;
    } catch (err) {
      if (!(err instanceof AiOutputError) || attempt === maxAttempts) throw err;
      previous = { expression: '', error: 'The answer was not valid JSON with an "expression".' };
      continue;
    }
    const expression = value.expression.trim();
    const checked = checkFormula(expression, input.schema, input.propertyId ?? undefined);
    if (checked.errors.length === 0) {
      return { expression, explanation: (value.explanation ?? '').trim(), resultType: checked.resultType ?? null, attempts: attempt, usages };
    }
    previous = { expression, error: checked.errors.map((e) => e.message).slice(0, 3).join('; ') };
  }
  const err = new AiOutputError("AI couldn't write a formula that passes the checker. Try describing it differently.");
  (err as AiOutputError & { usages?: AiUsage[] }).usages = usages;
  throw err;
}
