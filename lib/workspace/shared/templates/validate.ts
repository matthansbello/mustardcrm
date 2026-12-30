/**
 * Pure structural validation of a template definition: every local key resolves, two-way
 * relations pair up, rollups point at a relation and a property of its target database,
 * row values match their property types, and the install stays within write limits.
 *
 * Returns human-readable problems; an empty list means the template is installable.
 */
import { rollupAggregationsFor } from '../relations';
import type { PropertyDef, PropertyType } from '../types';
import type { TemplateDefinition, TplDatabase, TplDate, TplProperty, TplRow, TplValue, TplView } from './types';
import { flattenBlocks, walkTemplate } from './walk';

/** Upper bound on documents one install creates (pages + rows + databases + views). */
export const MAX_TEMPLATE_DOCS = 400;

const CATEGORIES = new Set(['projects', 'meetings', 'docs', 'content', 'education', 'planning']);
const KEY = /^[a-z][a-zA-Z0-9_-]{0,63}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const GROUPABLE: PropertyType[] = ['select', 'status', 'multi_select', 'person', 'checkbox', 'relation', 'date'];
const DATE_LIKE: PropertyType[] = ['date', 'created_time', 'last_edited_time'];
const READONLY: PropertyType[] = ['rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'unique_id'];
const CHART_X: PropertyType[] = ['select', 'status', 'multi_select', 'person', 'checkbox', 'date', 'created_time', 'last_edited_time'];
const FORM_FIELD: PropertyType[] = ['title', 'text', 'number', 'select', 'multi_select', 'status', 'date', 'person', 'files', 'checkbox', 'url', 'email', 'phone'];

function optionKeys(p: TplProperty): string[] {
  if (p.type === 'select' || p.type === 'multi_select') return p.options.map((o) => o.key);
  if (p.type === 'status') return [...p.groups.todo, ...p.groups.inProgress, ...p.groups.complete].map((o) => o.key);
  return [];
}

const isTplDate = (v: TplValue): v is TplDate =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Number.isInteger((v as TplDate).offsetDays);

export function validateTemplate(def: TemplateDefinition): string[] {
  const errors: string[] = [];
  const err = (msg: string) => errors.push(msg);

  // --- Summary --------------------------------------------------------------------------
  if (!/^[a-z0-9-]{2,64}$/.test(def.id)) err(`id "${def.id}" must be a lowercase slug`);
  if (!def.name.trim()) err('name is required');
  if (!def.description.trim()) err('description is required');
  if (!def.icon.trim()) err('icon is required');
  if (!CATEGORIES.has(def.category)) err(`unknown category "${def.category}"`);
  if (def.root.kind !== 'page') err('root must be a page');

  // --- Node keys ----------------------------------------------------------------------------
  const walked = walkTemplate(def);
  const nodeKeys = new Map<string, TplDatabase | null>(); // key → database (null for pages)
  for (const { node } of walked) {
    if (!KEY.test(node.key)) err(`node key "${node.key}" is not a valid key`);
    if (nodeKeys.has(node.key)) err(`duplicate page/database key "${node.key}"`);
    nodeKeys.set(node.key, node.kind === 'database' ? node : null);
    if (!node.title.trim()) err(`${node.key}: title is required`);
  }
  const dbs = new Map([...nodeKeys].filter((e): e is [string, TplDatabase] => e[1] !== null));
  const linkable = new Set([...nodeKeys].filter(([, d]) => d === null || !d.inline).map(([k]) => k));

  // --- Content blocks -----------------------------------------------------------------------
  const checkBlocks = (where: string, blocks: Parameters<typeof flattenBlocks>[0]) => {
    for (const b of flattenBlocks(blocks)) {
      if (b.type === 'database' && !dbs.has(b.database)) err(`${where}: database block references unknown database "${b.database}"`);
      if (b.type === 'pageLink' && !linkable.has(b.page)) err(`${where}: page link references unknown page "${b.page}"`);
      if (b.type === 'heading' && ![1, 2, 3].includes(b.level)) err(`${where}: heading level must be 1–3`);
    }
  };
  for (const { node } of walked) if (node.kind === 'page') checkBlocks(node.key, node.content);

  // --- Databases ------------------------------------------------------------------------------
  let docCount = 0;
  for (const { node } of walked) {
    docCount += 1;
    if (node.kind !== 'database') continue;
    const d = node;
    const where = d.key;
    const props = new Map<string, TplProperty>();
    for (const p of d.properties) {
      if (!KEY.test(p.key) || p.key === 'title') err(`${where}: invalid property key "${p.key}"`);
      if (props.has(p.key)) err(`${where}: duplicate property key "${p.key}"`);
      props.set(p.key, p);
      if (!p.name.trim()) err(`${where}.${p.key}: name is required`);
      const opts = optionKeys(p);
      if (new Set(opts).size !== opts.length) err(`${where}.${p.key}: duplicate option keys`);
      if (p.type === 'status' && (p.groups.todo.length === 0 || p.groups.complete.length === 0)) err(`${where}.${p.key}: status needs a to-do and a complete option`);
    }
    const names = d.properties.map((p) => p.name.toLowerCase());
    if (new Set([...names, (d.titleName ?? 'Name').toLowerCase()]).size !== names.length + 1) err(`${where}: property names must be unique`);
    const typeOf = (key: string): PropertyType | undefined => (key === 'title' ? 'title' : props.get(key)?.type);
    const ref = (ctx: string, key: string | undefined, allowed?: PropertyType[]) => {
      if (key === undefined) return;
      const t = typeOf(key);
      if (!t) err(`${where}: ${ctx} references unknown property "${key}"`);
      else if (allowed && !allowed.includes(t)) err(`${where}: ${ctx} property "${key}" has type ${t}, expected ${allowed.join('/')}`);
    };

    // Relations + rollups
    for (const p of d.properties) {
      if (p.type === 'relation') {
        const target = dbs.get(p.target);
        if (!target) {
          err(`${where}.${p.key}: relation targets unknown database "${p.target}"`);
          continue;
        }
        if (p.limit !== undefined && (!Number.isInteger(p.limit) || p.limit < 1)) err(`${where}.${p.key}: limit must be a positive integer`);
        if (p.reverse !== undefined) {
          const back = target.properties.find((q) => q.key === p.reverse);
          if (!back) err(`${where}.${p.key}: reverse property "${p.reverse}" not found in ${p.target}`);
          else if (back.type !== 'relation' || back.target !== d.key || back.reverse !== p.key) {
            err(`${where}.${p.key}: reverse ${p.target}.${p.reverse} must be a relation back to ${where}.${p.key}`);
          } else if (p.target === d.key && p.reverse === p.key) err(`${where}.${p.key}: a self-relation can't be its own reverse`);
        }
      }
      if (p.type === 'rollup') {
        const rel = props.get(p.relation);
        if (!rel || rel.type !== 'relation') {
          err(`${where}.${p.key}: rollup relation "${p.relation}" is not a relation in ${where}`);
          continue;
        }
        const target = dbs.get(rel.target);
        const tProp = target ? (p.target === 'title' ? ({ type: 'title' } as const) : target.properties.find((q) => q.key === p.target)) : undefined;
        if (!tProp) {
          err(`${where}.${p.key}: rollup target "${p.target}" not found in ${rel.target}`);
          continue;
        }
        // Same rule the rollup runtime applies (lib/workspace/shared/relations.ts); only `type` is read.
        const allowed = rollupAggregationsFor({ id: p.target, name: p.target, type: tProp.type } as PropertyDef);
        if (!allowed.includes(p.aggregation)) err(`${where}.${p.key}: ${p.aggregation} doesn't fit a ${tProp.type} target (allowed: ${allowed.join(', ')})`);
      }
    }

    // Sub-items / dependencies: a self-relation pair.
    const selfPair = (label: string, a: string, b: string, limitA?: number) => {
      const pa = props.get(a);
      const pb = props.get(b);
      if (!pa || pa.type !== 'relation' || pa.target !== d.key || pa.reverse !== b) err(`${where}: ${label} "${a}" must be a self-relation paired with "${b}"`);
      else if (limitA !== undefined && pa.limit !== limitA) err(`${where}: ${label} "${a}" must have limit ${limitA}`);
      if (!pb || pb.type !== 'relation' || pb.target !== d.key || pb.reverse !== a) err(`${where}: ${label} "${b}" must be a self-relation paired with "${a}"`);
    };
    if (d.subItems) selfPair('sub-items', d.subItems.parent, d.subItems.children, 1);
    if (d.dependencies) selfPair('dependencies', d.dependencies.blockedBy, d.dependencies.blocking);

    // Views
    if (d.views.length === 0) err(`${where}: needs at least one view`);
    for (const v of d.views) checkView(v, `view "${v.name}"`, ref, props, (m) => err(`${where}: ${m}`));
    docCount += d.views.length;

    // Rows + templates
    const rows = d.rows ?? [];
    const templates = d.rowTemplates ?? [];
    const rowKeys = new Set<string>();
    for (const r of [...rows, ...templates]) {
      if (r.key === undefined) continue;
      if (rowKeys.has(r.key)) err(`${where}: duplicate row key "${r.key}"`);
      rowKeys.add(r.key);
    }
    for (const r of rows) checkRow(r, `row "${r.title}"`, false);
    for (const t of templates) {
      checkRow(t, `template "${t.title}"`, true);
      const rec = t.recurrence;
      if (rec) {
        if (!Number.isInteger(rec.interval) || rec.interval < 1) err(`${where}: template "${t.title}" recurrence interval must be ≥ 1`);
        if (!HHMM.test(rec.time)) err(`${where}: template "${t.title}" recurrence time must be HH:mm`);
        if (rec.frequency === 'weekly' && (!rec.weekdays?.length || rec.weekdays.some((w) => !Number.isInteger(w) || w < 0 || w > 6))) {
          err(`${where}: template "${t.title}" weekly recurrence needs weekdays 0–6`);
        }
        if (rec.frequency === 'monthly' && (!rec.dayOfMonth || rec.dayOfMonth < 1 || rec.dayOfMonth > 31)) err(`${where}: template "${t.title}" monthly recurrence needs dayOfMonth 1–31`);
      }
    }
    if (templates.filter((t) => t.isDefault).length > 1) err(`${where}: at most one default template`);
    docCount += rows.length + templates.length;

    function checkRow(r: TplRow, ctx: string, isTemplate: boolean) {
      if (!r.title.trim()) err(`${where}: ${ctx} needs a title`);
      checkBlocks(`${where} ${ctx}`, r.content);
      for (const [key, raw] of Object.entries(r.values ?? {})) {
        const p = props.get(key);
        if (!p) {
          err(`${where}: ${ctx} sets unknown property "${key}"`);
          continue;
        }
        if (READONLY.includes(p.type)) {
          err(`${where}: ${ctx} sets read-only property "${key}"`);
          continue;
        }
        if (raw === null) continue;
        const bad = (expected: string) => err(`${where}: ${ctx}.${key} should be ${expected}`);
        switch (p.type) {
          case 'text':
          case 'url':
          case 'email':
          case 'phone':
            if (typeof raw !== 'string') bad('a string');
            break;
          case 'number':
            if (typeof raw !== 'number' || !Number.isFinite(raw)) bad('a number');
            break;
          case 'checkbox':
            if (typeof raw !== 'boolean') bad('a boolean');
            break;
          case 'select':
          case 'status':
            if (typeof raw !== 'string' || !optionKeys(p).includes(raw)) err(`${where}: ${ctx}.${key} references unknown option "${String(raw)}"`);
            break;
          case 'multi_select':
            if (!Array.isArray(raw)) bad('a list of option keys');
            else for (const k of raw) if (!optionKeys(p).includes(k)) err(`${where}: ${ctx}.${key} references unknown option "${k}"`);
            break;
          case 'date':
            if (!isTplDate(raw)) bad('{ offsetDays }');
            else {
              if (raw.endOffsetDays !== undefined && (!Number.isInteger(raw.endOffsetDays) || raw.endOffsetDays < raw.offsetDays)) bad('a range that ends on or after it starts');
              if (raw.time !== undefined && !HHMM.test(raw.time)) bad('a time in HH:mm');
            }
            break;
          case 'person': {
            const list = Array.isArray(raw) ? raw : [raw];
            if (list.some((v) => v !== 'me')) bad('"me" (templates cannot know other people)');
            break;
          }
          case 'files':
            bad('empty (files are not supported in templates)');
            break;
          case 'relation': {
            if (isTemplate) {
              err(`${where}: ${ctx} can't set relation "${key}" (row templates don't link rows)`);
              break;
            }
            const target = dbs.get(p.target);
            const list = Array.isArray(raw) ? raw : null;
            if (!list) {
              bad('a list of row keys');
              break;
            }
            const targetKeys = new Set([...(target?.rows ?? [])].flatMap((x) => (x.key ? [x.key] : [])));
            for (const k of list) if (!targetKeys.has(k)) err(`${where}: ${ctx}.${key} references unknown row "${k}" in ${p.target}`);
            if (p.target === d.key && r.key && list.includes(r.key)) err(`${where}: ${ctx}.${key} relates a row to itself`);
            break;
          }
        }
      }
    }
  }
  if (docCount > MAX_TEMPLATE_DOCS) err(`template creates ${docCount} documents; the limit is ${MAX_TEMPLATE_DOCS}`);

  // --- Relation limits after mirroring two-way values ------------------------------------------
  for (const d of dbs.values()) {
    for (const p of d.properties) {
      if (p.type !== 'relation') continue;
      const counts = new Map<string, Set<string>>(); // row key → related row keys
      const add = (rowKey: string, other: string) => {
        if (!counts.has(rowKey)) counts.set(rowKey, new Set());
        counts.get(rowKey)!.add(other);
      };
      (d.rows ?? []).forEach((r, i) => {
        const v = r.values?.[p.key];
        if (Array.isArray(v)) v.forEach((o) => add(r.key ?? `#${i + 1} “${r.title}”`, o));
      });
      if (p.reverse) {
        const target = dbs.get(p.target);
        const back = target?.properties.find((q) => q.key === p.reverse);
        if (target && back?.type === 'relation') {
          (target.rows ?? []).forEach((r, i) => {
            const v = r.values?.[back.key];
            if (Array.isArray(v)) v.forEach((o) => add(o, r.key ?? `${target.key}#${i + 1}`));
          });
        }
      }
      if (p.limit !== undefined) {
        for (const [rowKey, set] of counts) if (set.size > p.limit) err(`${d.key}: row "${rowKey}" has ${set.size} values in "${p.key}" (limit ${p.limit})`);
      }
    }
  }

  return errors;
}

function checkView(
  v: TplView,
  ctx: string,
  ref: (ctx: string, key: string | undefined, allowed?: PropertyType[]) => void,
  props: Map<string, TplProperty>,
  err: (msg: string) => void
) {
  if (!v.name.trim()) err(`${ctx}: name is required`);
  for (const k of v.visible ?? []) ref(`${ctx} visible`, k);
  for (const s of v.sorts ?? []) ref(`${ctx} sort`, s.property);
  ref(`${ctx} groupBy`, v.groupBy, GROUPABLE);
  for (const k of Object.keys(v.calculations ?? {})) ref(`${ctx} calculation`, k);
  for (const k of Object.keys(v.propertyWidths ?? {})) ref(`${ctx} width`, k);
  for (const c of v.filter?.conditions ?? []) {
    ref(`${ctx} filter`, c.property);
    const p = props.get(c.property);
    if (p && (p.type === 'select' || p.type === 'status' || p.type === 'multi_select') && c.operator !== 'status_group_is' && c.value !== undefined) {
      const keys = optionKeys(p);
      for (const k of Array.isArray(c.value) ? c.value : [c.value]) if (!keys.includes(String(k))) err(`${ctx}: filter references unknown option "${String(k)}"`);
    }
    if (c.operator === 'status_group_is') {
      for (const g of Array.isArray(c.value) ? c.value : [c.value]) if (!['todo', 'inProgress', 'complete'].includes(String(g))) err(`${ctx}: unknown status group "${String(g)}"`);
    }
  }
  const needs = (key: 'calendar' | 'timeline' | 'gallery' | 'chart' | 'form') => {
    if (v.type === key && !v[key]) err(`${ctx}: ${key} view needs its ${key} settings`);
  };
  needs('calendar');
  needs('timeline');
  needs('chart');
  needs('form');
  if (v.type === 'board' && !v.groupBy) err(`${ctx}: board view needs groupBy`);
  if (v.calendar) ref(`${ctx} calendar date`, v.calendar.date, DATE_LIKE);
  if (v.timeline) {
    ref(`${ctx} timeline start`, v.timeline.start, DATE_LIKE);
    ref(`${ctx} timeline end`, v.timeline.end, DATE_LIKE);
    for (const k of v.timeline.tableProperties ?? []) ref(`${ctx} timeline table`, k);
  }
  if (v.gallery) {
    ref(`${ctx} gallery files`, v.gallery.filesProperty, ['files']);
    if (v.gallery.cardPreview === 'files' && !v.gallery.filesProperty) err(`${ctx}: gallery files preview needs filesProperty`);
  }
  if (v.chart) {
    ref(`${ctx} chart x`, v.chart.x, CHART_X);
    if (v.chart.yAggregation !== 'count') {
      if (!v.chart.y) err(`${ctx}: chart ${v.chart.yAggregation} needs y`);
      ref(`${ctx} chart y`, v.chart.y, ['number']);
    }
    ref(`${ctx} chart group`, v.chart.group, CHART_X);
  }
  if (v.form) {
    if (v.form.fields.length === 0) err(`${ctx}: form needs fields`);
    const seen = new Set<string>();
    for (const f of v.form.fields) {
      ref(`${ctx} form field`, f.property, FORM_FIELD);
      if (seen.has(f.property)) err(`${ctx}: form field "${f.property}" appears twice`);
      seen.add(f.property);
    }
  }
}
