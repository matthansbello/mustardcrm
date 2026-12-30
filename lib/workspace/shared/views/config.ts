/**
 * Defaults and resolution of the Phase 3 view settings (calendar, timeline, gallery, chart,
 * form). A view's stored settings can be missing (layout switched from a table) or point at
 * a deleted property; `resolve*` always returns usable settings.
 */
import type { Schema } from '../query/context';
import type {
  CalendarViewConfig,
  ChartViewConfig,
  Database,
  DatabaseView,
  FormViewConfig,
  GalleryViewConfig,
  PropertyDef,
  PropertyType,
  TimelineViewConfig,
} from '../types';
import { CHART_GROUP_TYPES, CHART_X_TYPES } from './chart';
import { defaultFormConfig } from './form';

type SchemaSource = Pick<Database, 'properties' | 'propertyOrder'>;

/** Properties in schema order, read from `schema` (e.g. the query schema with rollup result types). */
export function orderedProps(database: SchemaSource, schema: Schema = database.properties): PropertyDef[] {
  return database.propertyOrder.map((id) => schema[id]).filter((p): p is PropertyDef => !!p);
}

export function firstOfType(props: PropertyDef[], types: readonly PropertyType[]): PropertyDef | null {
  for (const t of types) {
    const p = props.find((x) => x.type === t);
    if (p) return p;
  }
  return null;
}

const DATE_TYPES = ['date', 'created_time', 'last_edited_time'] as const;
export const isDateType = (p: PropertyDef | undefined | null): p is PropertyDef => !!p && (DATE_TYPES as readonly string[]).includes(p.type);
/** Date properties a view can write (not created/edited time, not computed). */
export const isWritableDate = (p: PropertyDef | undefined | null) => !!p && p.type === 'date';

export function dateProps(database: SchemaSource, schema?: Schema): PropertyDef[] {
  return orderedProps(database, schema).filter(isDateType);
}

export function resolveCalendarConfig(database: SchemaSource, view: Pick<DatabaseView, 'calendar'>, schema?: Schema): CalendarViewConfig {
  const props = orderedProps(database, schema);
  const stored = view.calendar;
  const valid = stored?.datePropertyId && isDateType(props.find((p) => p.id === stored.datePropertyId));
  return {
    datePropertyId: valid ? stored!.datePropertyId : (firstOfType(props, DATE_TYPES)?.id ?? ''),
    mode: stored?.mode === 'week' ? 'week' : 'month',
    showWeekends: stored?.showWeekends ?? true,
  };
}

export function resolveTimelineConfig(database: SchemaSource, view: Pick<DatabaseView, 'timeline'>, schema?: Schema): TimelineViewConfig {
  const props = orderedProps(database, schema);
  const stored = view.timeline;
  const byId = (id: string | null | undefined) => (id ? props.find((p) => p.id === id) : undefined);
  const start = isDateType(byId(stored?.startPropertyId)) ? stored!.startPropertyId : (firstOfType(props, DATE_TYPES)?.id ?? '');
  const end = stored?.endPropertyId && stored.endPropertyId !== start && isDateType(byId(stored.endPropertyId)) ? stored.endPropertyId : null;
  return {
    startPropertyId: start,
    endPropertyId: end,
    zoom: stored?.zoom && ['day', 'week', 'month', 'quarter'].includes(stored.zoom) ? stored.zoom : 'week',
    showDependencies: stored?.showDependencies ?? true,
    tableProperties: (stored?.tableProperties ?? []).filter((id) => !!byId(id)),
  };
}

export function resolveGalleryConfig(database: SchemaSource, view: Pick<DatabaseView, 'gallery'>, schema?: Schema): GalleryViewConfig {
  const props = orderedProps(database, schema);
  const stored = view.gallery;
  const files = props.filter((p) => p.type === 'files');
  const filesId = stored?.filesPropertyId && files.some((p) => p.id === stored.filesPropertyId) ? stored.filesPropertyId : (files[0]?.id ?? null);
  return {
    cardPreview: stored?.cardPreview ?? 'cover',
    filesPropertyId: filesId,
    cardSize: stored?.cardSize ?? 'medium',
    fitImage: stored?.fitImage ?? false,
  };
}

export function chartXProps(database: SchemaSource, schema?: Schema): PropertyDef[] {
  return orderedProps(database, schema).filter((p) => CHART_X_TYPES.has(p.type));
}
export function chartGroupProps(database: SchemaSource, schema?: Schema): PropertyDef[] {
  return orderedProps(database, schema).filter((p) => CHART_GROUP_TYPES.has(p.type));
}
export function numberProps(database: SchemaSource, schema?: Schema): PropertyDef[] {
  return orderedProps(database, schema).filter((p) => p.type === 'number');
}

export function resolveChartConfig(database: SchemaSource, view: Pick<DatabaseView, 'chart'>, schema?: Schema): ChartViewConfig {
  const xs = chartXProps(database, schema);
  const stored = view.chart;
  const x = (stored?.xPropertyId && xs.find((p) => p.id === stored.xPropertyId)) || firstOfType(xs, ['status', 'select', 'person', 'checkbox', 'multi_select', 'date']) || xs[0] || null;
  const nums = numberProps(database, schema);
  const yProp = stored?.yPropertyId && nums.some((p) => p.id === stored.yPropertyId) ? stored.yPropertyId : (nums[0]?.id ?? null);
  const yAggregation = stored?.yAggregation && stored.yAggregation !== 'count' && yProp ? stored.yAggregation : 'count';
  const groups = chartGroupProps(database, schema);
  const group = stored?.groupPropertyId && stored.groupPropertyId !== x?.id && groups.some((p) => p.id === stored.groupPropertyId) ? stored.groupPropertyId : null;
  return {
    chartType: stored?.chartType ?? 'bar',
    xPropertyId: x?.id ?? '',
    dateBucket: stored?.dateBucket ?? 'month',
    yAggregation,
    yPropertyId: yAggregation === 'count' ? (stored?.yPropertyId ?? null) : yProp,
    groupPropertyId: group,
  };
}

export function resolveFormConfig(database: Pick<Database, 'title' | 'properties' | 'propertyOrder' | 'titlePropertyId'>, view: Pick<DatabaseView, 'form'>): FormViewConfig {
  const stored = view.form;
  if (!stored) return defaultFormConfig(database);
  return {
    title: stored.title ?? '',
    description: stored.description ?? '',
    fields: Array.isArray(stored.fields) ? stored.fields.filter((f) => !!database.properties[f.propertyId]) : [],
    isPublic: !!stored.isPublic,
    publicToken: stored.publicToken ?? null,
    submitMessage: stored.submitMessage ?? '',
    allowFileUploads: stored.allowFileUploads ?? true,
  };
}
