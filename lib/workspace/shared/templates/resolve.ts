/**
 * Resolve a template definition's local keys into real ids: property schemas, views, rows
 * (with both sides of two-way relations filled), row templates and page content.
 *
 * Pure: the installer (lib/workspace/server/templates.ts) creates the pages and databases
 * first, passes their ids in, and writes what this returns.
 */
import { newId, shortId } from '../ids';
import { keysAfter } from '../sortKey';
import type {
  Audit,
  DatabaseView,
  FilterCondition,
  FilterGroup,
  PropertyDef,
  PropertyValue,
  Recurrence,
  SelectOption,
} from '../types';
import { nextRecurrence } from '../workItems';
import { dayInZone, resolveTplDate } from './dates';
import type { TemplateDefinition, TplBlock, TplDatabase, TplOption, TplProperty, TplRow, TplValue, TplView } from './types';
import type { ResolvedBlock } from './ydoc';
import { templateDatabases, walkTemplate } from './walk';

export const TITLE_KEY = 'title';

export type ResolvedView = Omit<DatabaseView, keyof Audit | 'id' | 'databaseId' | 'containerPageId'>;

export interface ResolvedRow {
  id: string;
  key?: string;
  title: string;
  icon: string | null;
  properties: Record<string, PropertyValue>;
  content: ResolvedBlock[];
  sortKey: string;
  isTemplate: boolean;
  /** Real rows only (templates aren't numbered). */
  rowNumber?: number;
  recurrence: Recurrence | null;
}

export interface ResolvedDatabase {
  key: string;
  id: string;
  title: string;
  description: string;
  properties: Record<string, PropertyDef>;
  propertyOrder: string[];
  titlePropertyId: string;
  subItems: { parentPropertyId: string; childrenPropertyId: string } | null;
  dependencies: { blockedByPropertyId: string; blockingPropertyId: string } | null;
  defaultTemplateId: string | null;
  views: ResolvedView[];
  rows: ResolvedRow[];
  templates: ResolvedRow[];
}

export interface ResolvedTemplate {
  databases: ResolvedDatabase[];
  /** Content of the root page, sub-pages and full-page database containers (non-empty only). */
  pageContents: { pageId: string; blocks: ResolvedBlock[] }[];
}

export interface ResolveInput {
  /** Real page id per page key; full-page databases' container pages are keyed by the database key. */
  pageIds: Record<string, string>;
  databaseIds: Record<string, string>;
  uid: string;
  /** Install time (sample dates are relative to its day in `timezone`). */
  now: Date;
  timezone: string;
  /** Id generators (injectable for tests). */
  genId?: () => string;
  genShortId?: () => string;
}

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Template references unknown ${what}.`);
  return value;
}

export function resolveTemplate(def: TemplateDefinition, input: ResolveInput): ResolvedTemplate {
  const genId = input.genId ?? (() => newId());
  const genShort = input.genShortId ?? shortId;
  const today = dayInZone(input.now, input.timezone);
  const dbs = templateDatabases(def);

  // --- 1. ids for properties, options and rows --------------------------------------------
  const propIds = new Map<string, Map<string, string>>(); // db key → prop key → id
  const optionIds = new Map<string, Map<string, string>>(); // `${db}/${prop}` → option key → id
  const rowIds = new Map<string, Map<string, string>>(); // db key → row key → id
  for (const d of dbs) {
    const props = new Map<string, string>([[TITLE_KEY, TITLE_KEY]]);
    for (const p of d.properties) {
      props.set(p.key, genShort());
      const opts = p.type === 'select' || p.type === 'multi_select' ? p.options : p.type === 'status' ? [...p.groups.todo, ...p.groups.inProgress, ...p.groups.complete] : [];
      if (opts.length) optionIds.set(`${d.key}/${p.key}`, new Map(opts.map((o) => [o.key, genShort()] as const)));
    }
    propIds.set(d.key, props);
    rowIds.set(d.key, new Map());
  }
  // Every row and template gets its id up front so relations can point anywhere.
  const rowIdOf = new Map<TplRow, string>();
  for (const d of dbs) {
    for (const r of [...(d.rows ?? []), ...(d.rowTemplates ?? [])]) {
      const id = genId();
      rowIdOf.set(r, id);
      if (r.key) rowIds.get(d.key)!.set(r.key, id);
    }
  }

  const pid = (dbKey: string, propKey: string) => must(propIds.get(dbKey)?.get(propKey), `property "${propKey}" in ${dbKey}`);
  const oid = (dbKey: string, propKey: string, optKey: string) => must(optionIds.get(`${dbKey}/${propKey}`)?.get(optKey), `option "${optKey}" of ${dbKey}.${propKey}`);
  const propOf = (d: TplDatabase, key: string) => d.properties.find((p) => p.key === key);

  // --- 2. property schemas ---------------------------------------------------------------
  const toOptions = (dbKey: string, propKey: string, opts: TplOption[]): SelectOption[] =>
    opts.map((o) => ({ id: oid(dbKey, propKey, o.key), name: o.name, color: o.color }));

  const resolveProperty = (d: TplDatabase, p: TplProperty): PropertyDef => {
    const base = { id: pid(d.key, p.key), name: p.name, ...(p.description ? { description: p.description } : {}) };
    switch (p.type) {
      case 'number':
        return { ...base, type: 'number', format: p.format ?? 'number', ...(p.currency ? { currency: p.currency } : {}), ...(p.decimals !== undefined ? { decimals: p.decimals } : {}) };
      case 'select':
      case 'multi_select':
        return { ...base, type: p.type, options: toOptions(d.key, p.key, p.options) };
      case 'status':
        return {
          ...base,
          type: 'status',
          groups: {
            todo: toOptions(d.key, p.key, p.groups.todo),
            inProgress: toOptions(d.key, p.key, p.groups.inProgress),
            complete: toOptions(d.key, p.key, p.groups.complete),
          },
        };
      case 'date':
        return { ...base, type: 'date', includeTime: p.includeTime ?? false, dateFormat: p.dateFormat ?? 'short' };
      case 'person':
        return { ...base, type: 'person', allowMultiple: p.allowMultiple ?? true };
      case 'relation':
        return {
          ...base,
          type: 'relation',
          targetDatabaseId: must(input.databaseIds[p.target], `database "${p.target}"`),
          twoWay: !!p.reverse,
          ...(p.reverse ? { reversePropertyId: pid(p.target, p.reverse) } : {}),
          ...(p.limit ? { limit: p.limit } : {}),
        };
      case 'rollup': {
        const rel = must(propOf(d, p.relation), `relation "${p.relation}"`);
        if (rel.type !== 'relation') throw new Error(`Rollup ${p.key} needs a relation.`);
        return { ...base, type: 'rollup', relationPropertyId: pid(d.key, p.relation), targetPropertyId: pid(rel.target, p.target), aggregation: p.aggregation };
      }
      case 'unique_id':
        return { ...base, type: 'unique_id', prefix: p.prefix ?? '' };
      default:
        return { ...base, type: p.type } as PropertyDef;
    }
  };

  // --- 3. row values (+ two-way mirroring) -------------------------------------------------
  const resolveValue = (d: TplDatabase, p: TplProperty, raw: TplValue): PropertyValue | undefined => {
    if (raw === null) return null;
    switch (p.type) {
      case 'select':
      case 'status':
        return oid(d.key, p.key, String(raw));
      case 'multi_select':
        return (Array.isArray(raw) ? raw : [String(raw)]).map((k) => oid(d.key, p.key, k));
      case 'relation': {
        const ids = rowIds.get(p.target)!;
        return (Array.isArray(raw) ? raw : [String(raw)]).map((k) => must(ids.get(k), `row "${k}" in ${p.target}`));
      }
      case 'person':
        return (Array.isArray(raw) ? raw : [String(raw)]).map((v) => (v === 'me' ? input.uid : v)).filter((v) => v === input.uid);
      case 'date':
        return typeof raw === 'object' && !Array.isArray(raw) ? resolveTplDate(raw, today) : undefined;
      case 'number':
        return typeof raw === 'number' ? raw : undefined;
      case 'checkbox':
        return raw === true;
      default:
        return typeof raw === 'string' ? raw : undefined;
    }
  };

  // rowId → propId → value
  const values = new Map<string, Record<string, PropertyValue>>();
  for (const d of dbs) {
    for (const r of [...(d.rows ?? []), ...(d.rowTemplates ?? [])]) {
      // The title lives in `page.title`, never in `properties` (same as createPage).
      const props: Record<string, PropertyValue> = {};
      for (const [key, raw] of Object.entries(r.values ?? {})) {
        const p = must(propOf(d, key), `property "${key}" in ${d.key}`);
        const v = resolveValue(d, p, raw);
        if (v !== undefined) props[pid(d.key, key)] = v;
      }
      values.set(rowIdOf.get(r)!, props);
    }
  }
  // Mirror two-way relations of real rows (templates never appear in another row's relation).
  for (const d of dbs) {
    for (const p of d.properties) {
      if (p.type !== 'relation' || !p.reverse) continue;
      const forward = pid(d.key, p.key);
      const reverse = pid(p.target, p.reverse);
      for (const r of d.rows ?? []) {
        const rowId = rowIdOf.get(r)!;
        const linked = (values.get(rowId)![forward] as string[] | undefined) ?? [];
        for (const otherId of linked) {
          const other = values.get(otherId);
          if (!other) continue;
          const list = (other[reverse] as string[] | undefined) ?? [];
          if (!list.includes(rowId)) other[reverse] = [...list, rowId];
        }
      }
    }
  }

  // --- 4. content blocks ---------------------------------------------------------------------
  const resolveBlocks = (blocks: TplBlock[] | undefined): ResolvedBlock[] =>
    (blocks ?? []).map((b): ResolvedBlock => {
      if (b.type === 'database') return { type: 'database', databaseId: must(input.databaseIds[b.database], `database "${b.database}"`) };
      if (b.type === 'pageLink') return { type: 'pageLink', pageId: must(input.pageIds[b.page], `page "${b.page}"`) };
      if (b.type === 'bullet' || b.type === 'numbered' || b.type === 'toggle') {
        return { type: b.type, text: b.text, ...(b.children?.length ? { children: resolveBlocks(b.children) } : {}) };
      }
      return b;
    });

  // --- 5. views --------------------------------------------------------------------------------
  const resolveView = (d: TplDatabase, v: TplView, sortKey: string, allProps: string[]): ResolvedView => {
    const p = (key: string) => pid(d.key, key);
    const filter: FilterGroup | null = v.filter?.conditions.length
      ? {
          kind: 'group',
          id: genShort(),
          conjunction: v.filter.conjunction,
          children: v.filter.conditions.map((c): FilterCondition => {
            const prop = propOf(d, c.property);
            let value = c.value;
            const optionLike = prop && (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select');
            if (optionLike && c.operator !== 'status_group_is' && value !== undefined) {
              value = Array.isArray(value) ? value.map((k) => oid(d.key, c.property, String(k))) : oid(d.key, c.property, String(value));
            }
            return { kind: 'condition', id: genShort(), propertyId: p(c.property), operator: c.operator, ...(value !== undefined ? { value } : {}) };
          }),
        }
      : null;
    const mapKeys = <T,>(rec: Record<string, T> | undefined) => Object.fromEntries(Object.entries(rec ?? {}).map(([k, val]) => [p(k), val]));
    const visibleProperties = v.visible ? [...new Set([TITLE_KEY, ...v.visible.map(p)])] : allProps;
    return {
      name: v.name,
      type: v.type,
      sortKey,
      filter,
      sorts: (v.sorts ?? []).map((s) => ({ propertyId: p(s.property), direction: s.direction })),
      groupBy: v.groupBy ? { propertyId: p(v.groupBy), hideEmpty: v.hideEmptyGroups ?? false } : null,
      visibleProperties,
      propertyWidths: mapKeys(v.propertyWidths),
      calculations: mapKeys(v.calculations),
      openPagesIn: v.openPagesIn ?? 'side_peek',
      board: v.type === 'board' ? (v.board ?? { cardPreview: 'none', cardSize: 'medium' }) : null,
      calendar: v.calendar ? { datePropertyId: p(v.calendar.date), mode: v.calendar.mode ?? 'month', showWeekends: v.calendar.showWeekends ?? true } : null,
      timeline: v.timeline
        ? {
            startPropertyId: p(v.timeline.start),
            endPropertyId: v.timeline.end ? p(v.timeline.end) : null,
            zoom: v.timeline.zoom,
            showDependencies: v.timeline.showDependencies ?? false,
            ...(v.timeline.tableProperties ? { tableProperties: v.timeline.tableProperties.map(p) } : {}),
          }
        : null,
      gallery: v.gallery
        ? { cardPreview: v.gallery.cardPreview, filesPropertyId: v.gallery.filesProperty ? p(v.gallery.filesProperty) : null, cardSize: v.gallery.cardSize, fitImage: v.gallery.fitImage ?? false }
        : null,
      chart: v.chart
        ? {
            chartType: v.chart.chartType,
            xPropertyId: p(v.chart.x),
            ...(v.chart.dateBucket ? { dateBucket: v.chart.dateBucket } : {}),
            yAggregation: v.chart.yAggregation,
            yPropertyId: v.chart.y ? p(v.chart.y) : null,
            groupPropertyId: v.chart.group ? p(v.chart.group) : null,
          }
        : null,
      form: v.form
        ? {
            title: v.form.title,
            description: v.form.description,
            fields: v.form.fields.map((f) => ({
              propertyId: p(f.property),
              required: f.required,
              ...(f.label ? { label: f.label } : {}),
              ...(f.description ? { description: f.description } : {}),
            })),
            isPublic: false,
            publicToken: null,
            submitMessage: v.form.submitMessage,
            allowFileUploads: v.form.allowFileUploads ?? false,
          }
        : null,
    };
  };

  // --- 6. assemble -------------------------------------------------------------------------------
  const databases: ResolvedDatabase[] = dbs.map((d) => {
    const titleProp: PropertyDef = { id: TITLE_KEY, name: d.titleName ?? 'Name', type: 'title' };
    const list = [titleProp, ...d.properties.map((p) => resolveProperty(d, p))];
    const propertyOrder = list.map((p) => p.id);
    const viewKeys = keysAfter(null, d.views.length);
    const rows = d.rows ?? [];
    const rowKeys = keysAfter(null, rows.length);
    const templates = d.rowTemplates ?? [];
    const templateKeys = keysAfter(null, templates.length);
    const toRow = (r: TplRow, sortKey: string, isTemplate: boolean, index: number): ResolvedRow => {
      const id = rowIdOf.get(r)!;
      const rec = isTemplate ? (r as NonNullable<TplDatabase['rowTemplates']>[number]).recurrence : undefined;
      let recurrence: Recurrence | null = null;
      if (rec) {
        const timezone = rec.timezone ?? input.timezone;
        const base = { frequency: rec.frequency, interval: rec.interval, time: rec.time, timezone, enabled: rec.enabled };
        const full: Recurrence = {
          ...base,
          ...(rec.weekdays ? { weekdays: rec.weekdays } : {}),
          ...(rec.dayOfMonth ? { dayOfMonth: rec.dayOfMonth } : {}),
          lastRunAt: null,
          nextRunAt: null,
        };
        // Same rule the recurrence job uses to advance it (lib/workspace/shared/workItems.ts).
        full.nextRunAt = nextRecurrence(full, input.now.getTime(), today);
        recurrence = full;
      }
      return {
        id,
        ...(r.key ? { key: r.key } : {}),
        title: r.title,
        icon: r.icon ?? null,
        properties: values.get(id)!,
        content: resolveBlocks(r.content),
        sortKey,
        isTemplate,
        ...(isTemplate ? {} : { rowNumber: index + 1 }),
        recurrence,
      };
    };
    const defaultTemplate = templates.find((t) => t.isDefault);
    return {
      key: d.key,
      id: must(input.databaseIds[d.key], `database "${d.key}"`),
      title: d.title,
      description: d.description ?? '',
      properties: Object.fromEntries(list.map((p) => [p.id, p])),
      propertyOrder,
      titlePropertyId: TITLE_KEY,
      subItems: d.subItems ? { parentPropertyId: pid(d.key, d.subItems.parent), childrenPropertyId: pid(d.key, d.subItems.children) } : null,
      dependencies: d.dependencies ? { blockedByPropertyId: pid(d.key, d.dependencies.blockedBy), blockingPropertyId: pid(d.key, d.dependencies.blocking) } : null,
      defaultTemplateId: defaultTemplate ? rowIdOf.get(defaultTemplate)! : null,
      views: d.views.map((v, i) => resolveView(d, v, viewKeys[i], propertyOrder)),
      rows: rows.map((r, i) => toRow(r, rowKeys[i], false, i)),
      templates: templates.map((t, i) => toRow(t, templateKeys[i], true, i)),
    };
  });

  // Page content: pages and full-page database containers. Inline databases that their host
  // page doesn't embed explicitly are appended to the host's content.
  const pageContents: ResolvedTemplate['pageContents'] = [];
  for (const { node } of walkTemplate(def)) {
    if (node.kind !== 'page') continue;
    const blocks = resolveBlocks(node.content);
    const embedded = new Set(blocks.flatMap((b) => (b.type === 'database' ? [b.databaseId] : [])));
    for (const child of node.children ?? []) {
      if (child.kind === 'database' && child.inline) {
        const id = must(input.databaseIds[child.key], `database "${child.key}"`);
        if (!embedded.has(id)) blocks.push({ type: 'database', databaseId: id });
      }
    }
    if (blocks.length) pageContents.push({ pageId: must(input.pageIds[node.key], `page "${node.key}"`), blocks });
  }
  return { databases, pageContents };
}
