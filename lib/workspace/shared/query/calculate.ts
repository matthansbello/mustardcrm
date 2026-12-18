/**
 * Footer calculations for table/board/list views.
 *
 * Results never contain NaN: a calculation with nothing to work on (average of no numbers,
 * percent of zero rows, earliest of no dates) returns `{ value: null, display: '—' }`.
 * A calculation that does not apply to the property type returns `{ value: null, display: '' }`,
 * the same as 'none'.
 */
import type { CalculationType, PropertyDef, RowRecord } from '../types';
import type { QueryContext } from './context';
import { calendarDay, dayIndex, formatDateForDisplay, safeTimeZone, toInstant } from './dates';
import { formatNumber, formatPercent, formatPlainNumber } from './format';
import { asDateStart, asFiles, asNumber, asStringArray, getRowValue, isEmptyValue, knownOptionIds } from './values';

export interface CalculationResult {
  /**
   * Counts and numbers: number. Percentages: 0–100. Date range: whole days.
   * earliest / latest: the stored date string. Nothing to show: null.
   */
  value: number | string | null;
  display: string;
}

export const NO_DATA = '—';
const NOT_APPLICABLE: CalculationResult = { value: null, display: '' };
const NOTHING: CalculationResult = { value: null, display: NO_DATA };

const BASE_CALCS: CalculationType[] = [
  'none',
  'count',
  'count_values',
  'count_empty',
  'count_not_empty',
  'percent_empty',
  'percent_not_empty',
];

export const CALCULATION_LABEL: Record<CalculationType, string> = {
  none: 'None',
  count: 'Count all',
  count_values: 'Count values',
  count_empty: 'Count empty',
  count_not_empty: 'Count not empty',
  percent_empty: 'Percent empty',
  percent_not_empty: 'Percent not empty',
  sum: 'Sum',
  avg: 'Average',
  min: 'Min',
  max: 'Max',
  median: 'Median',
  range: 'Range',
  earliest: 'Earliest date',
  latest: 'Latest date',
  checked: 'Checked',
  unchecked: 'Unchecked',
  percent_checked: 'Percent checked',
};

/** Calculations offered for a property, in menu order. */
export function calculationsFor(prop: PropertyDef): CalculationType[] {
  switch (prop.type) {
    case 'checkbox':
      return ['none', 'count', 'checked', 'unchecked', 'percent_checked'];
    case 'number':
    case 'unique_id':
      return [...BASE_CALCS, 'sum', 'avg', 'min', 'max', 'median', 'range'];
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return [...BASE_CALCS, 'earliest', 'latest', 'range'];
    default:
      return [...BASE_CALCS];
  }
}

const countResult = (n: number): CalculationResult => ({ value: n, display: formatPlainNumber(n, 0) });

function percentResult(part: number, total: number): CalculationResult {
  if (total === 0) return NOTHING;
  const pct = (part / total) * 100;
  return { value: pct, display: formatPercent(pct) };
}

/** Number of individual values in a cell (multi-valued types count each item). */
function valueCount(value: unknown, prop: PropertyDef): number {
  switch (prop.type) {
    case 'multi_select':
      return knownOptionIds(value, prop).length;
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
      return asStringArray(value).length;
    case 'files':
      return asFiles(value).length;
    default:
      return isEmptyValue(value, prop) ? 0 : 1;
  }
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function calculate(rows: RowRecord[], prop: PropertyDef, calc: CalculationType, ctx: QueryContext): CalculationResult {
  if (calc === 'none' || !calculationsFor(prop).includes(calc)) return NOT_APPLICABLE;
  const values = rows.map((row) => getRowValue(row, prop));
  const total = values.length;
  const emptyCount = () => values.filter((v) => isEmptyValue(v, prop)).length;
  const checkedCount = () => values.filter((v) => v === true).length;

  switch (calc) {
    case 'count':
      return countResult(total);
    case 'count_values':
      return countResult(values.reduce<number>((n, v) => n + valueCount(v, prop), 0));
    case 'count_empty':
      return countResult(emptyCount());
    case 'count_not_empty':
      return countResult(total - emptyCount());
    case 'percent_empty':
      return percentResult(emptyCount(), total);
    case 'percent_not_empty':
      return percentResult(total - emptyCount(), total);
    case 'checked':
      return countResult(checkedCount());
    case 'unchecked':
      return countResult(total - checkedCount());
    case 'percent_checked':
      return percentResult(checkedCount(), total);
  }

  if (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time') {
    return calculateDates(values, prop, calc, ctx);
  }
  return calculateNumbers(values, prop, calc);
}

function calculateNumbers(values: unknown[], prop: PropertyDef, calc: CalculationType): CalculationResult {
  const nums = values.map(asNumber).filter((n): n is number => n !== null);
  const fmt = (n: number) => (prop.type === 'number' ? formatNumber(n, prop) : formatPlainNumber(n, 2));
  const result = (n: number): CalculationResult => ({ value: n, display: fmt(n) });
  if (calc === 'sum') return result(nums.reduce((a, b) => a + b, 0));
  if (nums.length === 0) return NOTHING;
  const sorted = [...nums].sort((a, b) => a - b);
  switch (calc) {
    case 'avg':
      return result(nums.reduce((a, b) => a + b, 0) / nums.length);
    case 'min':
      return result(sorted[0]);
    case 'max':
      return result(sorted[sorted.length - 1]);
    case 'median':
      return result(median(sorted));
    case 'range':
      return result(sorted[sorted.length - 1] - sorted[0]);
    default:
      return NOT_APPLICABLE;
  }
}

function calculateDates(values: unknown[], prop: PropertyDef, calc: CalculationType, ctx: QueryContext): CalculationResult {
  const tz = safeTimeZone(ctx.timezone);
  const dates: { raw: string; at: number; day: string }[] = [];
  for (const v of values) {
    const start = asDateStart(v);
    if (!start) continue;
    const at = toInstant(start, tz);
    const day = calendarDay(start, tz);
    if (at !== null && day !== null) dates.push({ raw: start, at, day });
  }
  if (dates.length === 0) return NOTHING;
  let first = dates[0];
  let last = dates[0];
  for (const d of dates) {
    if (d.at < first.at) first = d;
    if (d.at > last.at) last = d;
  }
  const includeTime = prop.type !== 'date' || prop.includeTime;
  switch (calc) {
    case 'earliest':
      return { value: first.raw, display: formatDateForDisplay(first.raw, tz, includeTime) };
    case 'latest':
      return { value: last.raw, display: formatDateForDisplay(last.raw, tz, includeTime) };
    case 'range': {
      const days = dayIndex(last.day) - dayIndex(first.day);
      return { value: days, display: `${formatPlainNumber(days, 0)} ${days === 1 ? 'day' : 'days'}` };
    }
    default:
      return NOT_APPLICABLE;
  }
}
