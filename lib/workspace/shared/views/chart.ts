/**
 * Chart view data: bucket rows into categories (x) and optional series (group), aggregate
 * a measure (count, or sum/avg/min/max/median of a number property), plus axis ticks and
 * donut geometry. Pure; the SVG lives in components/workspace/database/views/ChartView.
 */
import { displayName, type QueryContext, type Schema } from '../query/context';
import { calendarDay } from '../query/dates';
import { asDateStart, asNumber, asStringArray, asString, getRowValue, knownOptionIds, optionsOf } from '../query/values';
import type { ChartAggregation, ChartViewConfig, Color, PropertyDef, PropertyType, RowRecord } from '../types';
import { startOfWeek } from './calendar';
import { addDays } from './dates';

export type DateBucket = NonNullable<ChartViewConfig['dateBucket']>;
export const DATE_BUCKETS: readonly DateBucket[] = ['day', 'week', 'month', 'quarter', 'year'];

export const EMPTY_KEY = '__empty__';
export const OTHER_KEY = '__other__';

/** Property types that can be the category axis. */
export const CHART_X_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>([
  'select',
  'status',
  'multi_select',
  'person',
  'created_by',
  'last_edited_by',
  'checkbox',
  'date',
  'created_time',
  'last_edited_time',
]);
/** Property types that can split a chart into series (no dates). */
export const CHART_GROUP_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>(['select', 'status', 'multi_select', 'person', 'created_by', 'last_edited_by', 'checkbox']);

const DATE_X: ReadonlySet<PropertyType> = new Set<PropertyType>(['date', 'created_time', 'last_edited_time']);
export const isDateProp = (p: PropertyDef | null | undefined) => !!p && DATE_X.has(p.type);

/**
 * Calm categorical palette for the dark surface, in fixed order (never cycled: series past
 * the eighth fold into "Other"). Validated adjacent-pair CVD-safe on a dark surface.
 */
export const CATEGORICAL_PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'] as const;
export const MAX_SERIES = CATEGORICAL_PALETTE.length;
export const OTHER_COLOR = '#6b7283';

/** Mark colours for option colours (the 400 tones behind OPTION_DOT_CLASS). */
export const OPTION_HEX: Record<Color, string> = {
  default: '#969dae',
  gray: '#a1a1aa',
  brown: '#c2793a',
  orange: '#fb923c',
  yellow: '#facc15',
  green: '#34d399',
  blue: '#60a5fa',
  purple: '#a78bfa',
  pink: '#f472b6',
  red: '#fb7185',
};

export interface ChartKey {
  key: string;
  label: string;
  /** Hex colour for marks of this key. */
  color: string;
}

export interface ChartData {
  categories: ChartKey[];
  series: ChartKey[];
  /** values[seriesIndex][categoryIndex]; null = no numbers to aggregate. */
  values: (number | null)[][];
  /** Rows that took part (had a category). */
  rowCount: number;
  /** For axis labels: "Count", "Sum of Budget", … */
  measureLabel: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Bucket key of a calendar day. Keys sort chronologically as strings. */
export function bucketKey(day: string, bucket: DateBucket): string {
  switch (bucket) {
    case 'day':
      return day;
    case 'week':
      return startOfWeek(day);
    case 'month':
      return day.slice(0, 7);
    case 'quarter':
      return `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
    case 'year':
      return day.slice(0, 4);
  }
}

export function bucketLabel(key: string, bucket: DateBucket): string {
  switch (bucket) {
    case 'day':
      return `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
    case 'week':
      return `Week of ${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
    case 'month':
      return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
    case 'quarter':
      return `${key.slice(5)} ${key.slice(0, 4)}`;
    case 'year':
      return key;
  }
}

/** The bucket after `key` (for filling gaps between the first and last bucket). */
export function nextBucket(key: string, bucket: DateBucket): string {
  switch (bucket) {
    case 'day':
      return addDays(key, 1);
    case 'week':
      return addDays(key, 7);
    case 'month': {
      const y = Number(key.slice(0, 4));
      const m = Number(key.slice(5, 7));
      return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    case 'quarter': {
      const y = Number(key.slice(0, 4));
      const q = Number(key.slice(6));
      return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
    }
    case 'year':
      return String(Number(key) + 1);
  }
}

/** Keys a row falls under for `prop` (several for multi-select / people). */
export function rowKeys(row: RowRecord, prop: PropertyDef, ctx: QueryContext, bucket: DateBucket = 'month'): string[] {
  const value = getRowValue(row, prop);
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select': {
      const ids = knownOptionIds(value, prop);
      return ids.length ? (prop.type === 'multi_select' ? ids : [ids[0]]) : [EMPTY_KEY];
    }
    case 'person':
    case 'created_by':
    case 'last_edited_by': {
      const ids = [...new Set(asStringArray(value))];
      return ids.length ? ids : [EMPTY_KEY];
    }
    case 'checkbox':
      return [value === true ? 'checked' : 'unchecked'];
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const start = asDateStart(value);
      const day = start ? calendarDay(start, ctx.timezone) : null;
      return [day ? bucketKey(day, bucket) : EMPTY_KEY];
    }
    default: {
      const s = (asString(value) ?? '').trim();
      return [s || EMPTY_KEY];
    }
  }
}

/** All keys for `prop` in display order, given the keys that occur. */
function orderedKeys(prop: PropertyDef, present: Map<string, number>, ctx: QueryContext, bucket: DateBucket): ChartKey[] {
  const out: ChartKey[] = [];
  const empty = (): ChartKey => ({ key: EMPTY_KEY, label: `No ${prop.name}`, color: OTHER_COLOR });
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      for (const o of optionsOf(prop)) out.push({ key: o.id, label: o.name, color: OPTION_HEX[o.color] ?? OPTION_HEX.default });
      break;
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      [...present.keys()]
        .filter((k) => k !== EMPTY_KEY)
        .map((k) => ({ key: k, label: displayName(k, ctx), color: '' }))
        .sort((a, b) => a.label.localeCompare(b.label))
        .forEach((k) => out.push(k));
      break;
    case 'checkbox':
      out.push({ key: 'checked', label: 'Checked', color: '' }, { key: 'unchecked', label: 'Not checked', color: '' });
      break;
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const keys = [...present.keys()].filter((k) => k !== EMPTY_KEY).sort();
      if (keys.length) {
        // Fill the gaps so time reads evenly, unless that would be huge.
        const filled: string[] = [];
        for (let k = keys[0]; k <= keys[keys.length - 1] && filled.length <= 400; k = nextBucket(k, bucket)) filled.push(k);
        for (const k of filled.length > 400 ? keys : filled) out.push({ key: k, label: bucketLabel(k, bucket), color: '' });
      }
      break;
    }
    default:
      [...present.keys()]
        .filter((k) => k !== EMPTY_KEY)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .forEach((k) => out.push({ key: k, label: k, color: '' }));
  }
  if (present.has(EMPTY_KEY)) out.push(empty());
  return out;
}

/** Fill palette colours (fixed order) for keys without an option colour. */
function paint(keys: ChartKey[]): ChartKey[] {
  let slot = 0;
  return keys.map((k) => {
    if (k.color) return k;
    const color = CATEGORICAL_PALETTE[slot % CATEGORICAL_PALETTE.length];
    slot++;
    return { ...k, color };
  });
}

/** Keep the `max - 1` biggest keys (by row count) and fold the rest into "Other". */
function foldKeys(keys: ChartKey[], counts: Map<string, number>, max: number): { keys: ChartKey[]; map: Map<string, string> } {
  const map = new Map<string, string>();
  const used = keys.filter((k) => (counts.get(k.key) ?? 0) > 0);
  if (used.length <= max) {
    keys.forEach((k) => map.set(k.key, k.key));
    return { keys, map };
  }
  const keep = new Set(
    [...used]
      .sort((a, b) => (counts.get(b.key) ?? 0) - (counts.get(a.key) ?? 0))
      .slice(0, max - 1)
      .map((k) => k.key)
  );
  const kept = keys.filter((k) => keep.has(k.key));
  keys.forEach((k) => map.set(k.key, keep.has(k.key) ? k.key : OTHER_KEY));
  return { keys: [...kept, { key: OTHER_KEY, label: 'Other', color: OTHER_COLOR }], map };
}

export function aggregate(values: number[], agg: ChartAggregation, rowCount: number): number | null {
  if (agg === 'count') return rowCount;
  if (agg === 'sum') return values.reduce((a, b) => a + b, 0);
  if (!values.length) return null;
  switch (agg) {
    case 'avg':
      return values.reduce((a, b) => a + b, 0) / values.length;
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    case 'median': {
      const s = [...values].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    }
  }
}

const AGG_LABEL: Record<ChartAggregation, string> = { count: 'Count', sum: 'Sum', avg: 'Average', min: 'Minimum', max: 'Maximum', median: 'Median' };

export function measureLabel(config: Pick<ChartViewConfig, 'yAggregation' | 'yPropertyId'>, schema: Schema): string {
  const y = config.yPropertyId ? schema[config.yPropertyId] : null;
  if (config.yAggregation === 'count' || !y) return 'Count';
  return `${AGG_LABEL[config.yAggregation]} of ${y.name}`;
}

/**
 * Aggregate rows for a chart. Returns null when the x property is missing.
 * Donuts ignore the group and fold slices past the eighth into "Other"; series always fold
 * past the eighth so colours are never reused.
 */
export function buildChartData(rows: RowRecord[], schema: Schema, config: ChartViewConfig, ctx: QueryContext): ChartData | null {
  const xProp = schema[config.xPropertyId];
  if (!xProp) return null;
  const bucket = config.dateBucket ?? 'month';
  const yProp = config.yAggregation !== 'count' && config.yPropertyId ? schema[config.yPropertyId] : null;
  const agg: ChartAggregation = yProp ? config.yAggregation : 'count';
  const groupProp = config.chartType !== 'donut' && config.groupPropertyId ? (schema[config.groupPropertyId] ?? null) : null;

  // Keys per row, and how many rows each key has.
  const xCounts = new Map<string, number>();
  const gCounts = new Map<string, number>();
  const perRow = rows.map((row) => {
    const xs = rowKeys(row, xProp, ctx, bucket);
    const gs = groupProp ? rowKeys(row, groupProp, ctx) : ['all'];
    xs.forEach((k) => xCounts.set(k, (xCounts.get(k) ?? 0) + 1));
    gs.forEach((k) => gCounts.set(k, (gCounts.get(k) ?? 0) + 1));
    return { row, xs, gs };
  });

  let categories = orderedKeys(xProp, xCounts, ctx, bucket);
  let xMap = new Map(categories.map((k) => [k.key, k.key] as const));
  if (config.chartType === 'donut') {
    const folded = foldKeys(categories, xCounts, MAX_SERIES);
    categories = folded.keys;
    xMap = folded.map;
  }
  categories = config.chartType === 'donut' ? paint(categories) : categories;

  let series: ChartKey[];
  let gMap: Map<string, string>;
  if (groupProp) {
    const folded = foldKeys(orderedKeys(groupProp, gCounts, ctx, 'month'), gCounts, MAX_SERIES);
    series = paint(folded.keys).filter((s) => s.key === OTHER_KEY || (gCounts.get(s.key) ?? 0) > 0);
    gMap = folded.map;
  } else {
    series = [{ key: 'all', label: measureLabel({ yAggregation: agg, yPropertyId: yProp?.id ?? null }, schema), color: CATEGORICAL_PALETTE[0] }];
    gMap = new Map([['all', 'all']]);
  }

  const xIndex = new Map(categories.map((c, i) => [c.key, i] as const));
  const sIndex = new Map(series.map((s, i) => [s.key, i] as const));
  const buckets = series.map(() => categories.map(() => ({ rows: 0, nums: [] as number[] })));
  let rowCount = 0;
  for (const { row, xs, gs } of perRow) {
    let counted = false;
    const num = yProp ? asNumber(getRowValue(row, yProp)) : null;
    const xSeen = new Set<number>();
    for (const xk of xs) {
      const xi = xIndex.get(xMap.get(xk) ?? xk);
      if (xi === undefined || xSeen.has(xi)) continue;
      xSeen.add(xi);
      const sSeen = new Set<number>();
      for (const gk of gs) {
        const si = sIndex.get(gMap.get(gk) ?? gk);
        if (si === undefined || sSeen.has(si)) continue;
        sSeen.add(si);
        const b = buckets[si][xi];
        b.rows++;
        if (num !== null) b.nums.push(num);
        counted = true;
      }
    }
    if (counted) rowCount++;
  }

  return {
    categories,
    series,
    values: buckets.map((cats) => cats.map((b) => aggregate(b.nums, agg, b.rows))),
    rowCount,
    measureLabel: measureLabel({ yAggregation: agg, yPropertyId: yProp?.id ?? null }, schema),
  };
}

/** Round axis ticks from 0 (or a negative min) up to at least `max`. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (hi === lo) return [0, 1];
  const rough = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v < hi + step * 0.999; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Stacked totals per category (for stacked bars). */
export function stackTotals(values: (number | null)[][]): number[] {
  if (!values.length) return [];
  return values[0].map((_, ci) => values.reduce((sum, s) => sum + (s[ci] ?? 0), 0));
}

export interface DonutSlice {
  index: number;
  value: number;
  startAngle: number;
  endAngle: number;
}

/** Angles (radians, clockwise from 12 o'clock) for positive values. */
export function donutSlices(values: (number | null)[]): DonutSlice[] {
  const total = values.reduce<number>((s, v) => s + (v && v > 0 ? v : 0), 0);
  if (total <= 0) return [];
  let a = 0;
  const out: DonutSlice[] = [];
  values.forEach((v, index) => {
    if (!v || v <= 0) return;
    const sweep = (v / total) * Math.PI * 2;
    out.push({ index, value: v, startAngle: a, endAngle: a + sweep });
    a += sweep;
  });
  return out;
}

/** SVG path of a ring segment. A full circle is drawn as two halves. */
export function arcPath(cx: number, cy: number, r: number, inner: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    return `${arcPath(cx, cy, r, inner, 0, Math.PI)} ${arcPath(cx, cy, r, inner, Math.PI, Math.PI * 2)}`;
  }
  const pt = (rad: number, a: number) => [cx + rad * Math.sin(a), cy - rad * Math.cos(a)].map((n) => Number(n.toFixed(3)));
  const [x0, y0] = pt(r, a0);
  const [x1, y1] = pt(r, a1);
  const [x2, y2] = pt(inner, a1);
  const [x3, y3] = pt(inner, a0);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 ${large} 0 ${x3},${y3} Z`;
}
