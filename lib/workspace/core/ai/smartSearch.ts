/**
 * Smart search (notionprd.md §9.2.7): a natural-language query in quick find ("tasks assigned
 * to me due this week") becomes { databaseId, filter, sorts } in the shared filter format,
 * which the client then runs with the normal query engine.
 *
 * The model only ever sees the query and the *schemas* (names, types, option names) of
 * databases the caller may view and AI may read; never row content. Its answer is validated
 * against the chosen schema: unknown properties / options / people are rejected, "me" becomes
 * the caller, relative dates are given in the workspace time zone.
 */
import { z } from 'zod';
import { operatorsFor } from '../../shared/query/operators';
import { RELATIVE_DATE_VALUES, validateFilter } from '../../shared/query/filter';
import type { Database, FilterCondition, FilterGroup, FilterOperator, PropertyDef, SortSpec, WorkspaceMember } from '../../shared/types';
import { describeProperties, optionsOf, todayLine } from './generate';
import { dataBlock, systemPrompt } from './prompts';

const FILTER_OPERATORS = [
  'is',
  'is_not',
  'contains',
  'does_not_contain',
  'starts_with',
  'ends_with',
  'is_empty',
  'is_not_empty',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'before',
  'after',
  'on_or_before',
  'on_or_after',
  'within_past_days',
  'within_next_days',
  'is_checked',
  'is_not_checked',
  'is_me',
  'is_not_me',
  'status_group_is',
] as const satisfies readonly FilterOperator[];

/** Property types the model may filter on (values it can reason about from the schema alone). */
const SEARCHABLE: PropertyDef['type'][] = [
  'title',
  'text',
  'url',
  'email',
  'phone',
  'number',
  'unique_id',
  'select',
  'status',
  'multi_select',
  'person',
  'created_by',
  'last_edited_by',
  'date',
  'created_time',
  'last_edited_time',
  'checkbox',
];

export const smartSearchOutputSchema = z.object({
  /** Null when no database fits the question. */
  databaseId: z.string().max(128).nullable(),
  conjunction: z.enum(['and', 'or']).default('and'),
  conditions: z
    .array(
      z.object({
        property: z.string().max(120),
        operator: z.string().max(40),
        value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200)).max(20), z.null()]).optional(),
      })
    )
    .max(12)
    .default([]),
  sorts: z
    .array(z.object({ property: z.string().max(120), direction: z.enum(['asc', 'desc']).default('asc') }))
    .max(3)
    .default([]),
  /** One line describing what was searched, shown to the user. */
  summary: z.string().max(240).default(''),
});
export type SmartSearchOutput = z.infer<typeof smartSearchOutputSchema>;

export interface SearchableDatabase {
  id: string;
  title: string;
  properties: Record<string, PropertyDef>;
  propertyOrder: string[];
  /** Not sent to the model; lets the caller open the result. */
  containerPageId?: string;
}

export function searchableProperties(db: Pick<Database, 'properties' | 'propertyOrder'>): PropertyDef[] {
  const order = [...(db.propertyOrder ?? []), ...Object.keys(db.properties)];
  const seen = new Set<string>();
  return order
    .map((id) => db.properties[id])
    .filter((p): p is PropertyDef => !!p && !seen.has(p.id) && !!seen.add(p.id) && SEARCHABLE.includes(p.type));
}

export function smartSearchPrompt(query: string, databases: SearchableDatabase[], now: Date, timezone: string) {
  const schemas = databases
    .map((d) => `Database id=${JSON.stringify(d.id)} title=${JSON.stringify(d.title || 'Untitled')}\n${describeProperties(searchableProperties(d))}`)
    .join('\n\n');
  return {
    system: systemPrompt(
      [
        'You turn a search question into a database filter. Return JSON only:',
        '{"databaseId": id or null, "conjunction": "and"|"or", "conditions": [{"property": exact property name, "operator": op, "value": value}],',
        ' "sorts": [{"property": name, "direction": "asc"|"desc"}], "summary": one short line saying what you searched}.',
        'Pick the single database that best answers the question; databaseId null if none fits.',
        `Operators: ${FILTER_OPERATORS.join(', ')}.`,
        'Text: is/is_not/contains/does_not_contain/starts_with/ends_with. Number: eq/neq/gt/gte/lt/lte. Checkbox: is_checked/is_not_checked (no value).',
        'select/status: is/is_not with an option name (or a list of names); status_group_is with "todo", "inProgress" or "complete". multi_select: contains/does_not_contain with option names.',
        'People: is_me/is_not_me for the person asking (no value); contains/does_not_contain with a person\'s name or email.',
        'Dates: is/before/after/on_or_before/on_or_after with YYYY-MM-DD or one of today, tomorrow, yesterday, one_week_ago, one_week_from_now; within_past_days/within_next_days with a number of days.',
        '"This week" means Monday to Sunday of the current week: use on_or_after Monday and on_or_before Sunday.',
        'Use is_empty/is_not_empty (no value) for missing values. Only use properties and options that exist.',
        todayLine(now, timezone),
      ].join('\n')
    ),
    message: [`Question: ${query.trim()}`, dataBlock('schemas', schemas, 60_000)].join('\n\n'),
  };
}

export interface SmartSearchResult {
  databaseId: string;
  filter: FilterGroup;
  sorts: SortSpec[];
  summary: string;
}

export type SmartSearchConversion = { ok: true; result: SmartSearchResult } | { ok: false; errors: string[]; notFound?: boolean };

const norm = (s: string) => s.trim().toLowerCase();
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_GROUPS: Record<string, 'todo' | 'inProgress' | 'complete'> = {
  todo: 'todo',
  'to do': 'todo',
  'to-do': 'todo',
  'not started': 'todo',
  inprogress: 'inProgress',
  'in progress': 'inProgress',
  in_progress: 'inProgress',
  complete: 'complete',
  completed: 'complete',
  done: 'complete',
};

function findProperty(db: SearchableDatabase, name: string): PropertyDef | undefined {
  const props = searchableProperties(db);
  const n = norm(name);
  return props.find((p) => norm(p.name) === n) ?? props.find((p) => p.id === name) ?? (['title', 'name'].includes(n) ? props.find((p) => p.type === 'title') : undefined);
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === null || v === undefined || v === '' ? [] : [String(v)]);

/**
 * Validate the model's answer against the chosen database and turn names into ids.
 * `uid`: the caller ("me"); `members`: for people named in the question.
 */
export function toSmartSearchResult(
  out: SmartSearchOutput,
  databases: SearchableDatabase[],
  ctx: { uid: string; members: Pick<WorkspaceMember, 'uid' | 'displayName' | 'email'>[] }
): SmartSearchConversion {
  if (!out.databaseId) return { ok: false, notFound: true, errors: ['No database matches that question.'] };
  const db = databases.find((d) => d.id === out.databaseId);
  if (!db) return { ok: false, errors: [`Unknown database "${out.databaseId}". Choose one of the listed ids.`] };

  const errors: string[] = [];
  const children: FilterCondition[] = [];
  out.conditions.forEach((c, i) => {
    const prop = findProperty(db, c.property);
    if (!prop) {
      errors.push(`Property "${c.property}" doesn't exist in this database.`);
      return;
    }
    let operator = c.operator as FilterOperator;
    if (!(FILTER_OPERATORS as readonly string[]).includes(operator)) {
      errors.push(`Unknown operator "${c.operator}".`);
      return;
    }
    let value: unknown = c.value ?? undefined;
    const isPerson = prop.type === 'person' || prop.type === 'created_by' || prop.type === 'last_edited_by';

    if (isPerson && (operator === 'contains' || operator === 'does_not_contain' || operator === 'is' || operator === 'is_not')) {
      const names = asList(value);
      const negate = operator === 'does_not_contain' || operator === 'is_not';
      if (names.length === 1 && ['me', 'myself', 'i'].includes(norm(names[0]))) {
        operator = negate ? 'is_not_me' : 'is_me';
        value = undefined;
      } else {
        const uids = names.map((n) => (['me', 'myself', 'i'].includes(norm(n)) ? ctx.uid : ctx.members.find((m) => norm(m.displayName) === norm(n) || norm(m.email) === norm(n))?.uid));
        if (uids.some((u) => !u)) {
          errors.push(`No member matches ${JSON.stringify(names.join(', '))}.`);
          return;
        }
        operator = negate ? 'does_not_contain' : 'contains';
        value = [...new Set(uids as string[])];
      }
    }

    if (!operatorsFor(prop).includes(operator)) {
      errors.push(`Operator "${operator}" can't be used with ${prop.type} property "${prop.name}".`);
      return;
    }

    switch (operator) {
      case 'is_empty':
      case 'is_not_empty':
      case 'is_checked':
      case 'is_not_checked':
      case 'is_me':
      case 'is_not_me':
        value = undefined;
        break;
      case 'status_group_is': {
        const groups = asList(value).map((g) => STATUS_GROUPS[norm(g)] ?? STATUS_GROUPS[norm(g).replace(/\s+/g, '')]);
        if (!groups.length || groups.some((g) => !g)) {
          errors.push(`status_group_is needs "todo", "inProgress" or "complete".`);
          return;
        }
        value = [...new Set(groups)];
        break;
      }
      case 'within_past_days':
      case 'within_next_days': {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0 || n > 3660) {
          errors.push(`${operator} needs a number of days.`);
          return;
        }
        value = Math.round(n);
        break;
      }
      default:
        if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
          const options = optionsOf(prop);
          const ids = asList(value).map((n) => options.find((o) => norm(o.name) === norm(n) || o.id === n)?.id);
          if (!ids.length || ids.some((x) => !x)) {
            errors.push(`"${asList(value).join(', ')}" is not an option of "${prop.name}" (options: ${options.map((o) => o.name).join(', ')}).`);
            return;
          }
          value = ids.length === 1 && prop.type !== 'multi_select' ? ids[0] : ids;
        } else if (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time') {
          const v = String(value ?? '').trim();
          if (!ISO_DAY.test(v) && !(v in RELATIVE_DATE_VALUES)) {
            errors.push(`Date "${v}" must be YYYY-MM-DD or a relative keyword.`);
            return;
          }
          value = v;
        } else if (prop.type === 'number' || prop.type === 'unique_id') {
          const n = Number(value);
          if (!Number.isFinite(n)) {
            errors.push(`"${prop.name}" needs a number.`);
            return;
          }
          value = n;
        } else if (!isPerson) {
          const v = String(value ?? '').trim();
          if (!v) {
            errors.push(`"${prop.name}" needs a value for ${operator}.`);
            return;
          }
          value = v.slice(0, 200);
        }
    }
    children.push({ kind: 'condition', id: `ai${i + 1}`, propertyId: prop.id, operator, ...(value !== undefined ? { value } : {}) });
  });

  const sorts: SortSpec[] = [];
  for (const s of out.sorts) {
    const prop = findProperty(db, s.property);
    if (!prop) errors.push(`Sort property "${s.property}" doesn't exist.`);
    else if (!sorts.some((x) => x.propertyId === prop.id)) sorts.push({ propertyId: prop.id, direction: s.direction });
  }

  const filter: FilterGroup = { kind: 'group', id: 'ai-root', conjunction: out.conjunction, children };
  errors.push(...validateFilter(filter, db.properties));
  if (errors.length) return { ok: false, errors };
  return { ok: true, result: { databaseId: db.id, filter, sorts, summary: out.summary.trim() } };
}
