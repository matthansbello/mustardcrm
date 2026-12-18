/**
 * Shared database query engine (notionprd.md §6.4): filter, sort, group, search and footer
 * calculations over ≤ CLIENT_QUERY_ROW_LIMIT rows. Pure TypeScript — safe in the browser,
 * route handlers and Cloud Functions.
 */
export { type QueryContext, type Schema, makeContext, displayName } from './context';
export {
  STATUS_GROUP_ORDER,
  type StatusGroupKey,
  TEXT_LIKE_TYPES,
  NUMBER_TYPES,
  DATE_TYPES,
  PERSON_TYPES,
  getRowValue,
  isEmptyValue,
  valueToText,
  optionsOf,
  findOption,
  statusGroupOf,
  knownOptionIds,
  asString,
  asNumber,
  asStringArray,
  asDateStart,
  asDateEnd,
  asFiles,
} from './values';
export { operatorsFor, defaultOperatorFor, operatorNeedsValue, operatorLabel } from './operators';
export {
  MAX_FILTER_DEPTH,
  RELATIVE_DATE_VALUES,
  type RelativeDateValue,
  matchesFilter,
  filterRows,
  isConditionActive,
  validateFilter,
  filterDepth,
  resolveFilterDay,
  todayIn,
} from './filter';
export { sortRows, textCollator } from './sort';
export {
  type RowGroup,
  type GroupOptions,
  EMPTY_GROUP_KEY,
  CHECKED_GROUP_KEY,
  UNCHECKED_GROUP_KEY,
  groupRows,
  isGroupable,
} from './group';
export { matchesSearch, rowSearchText } from './search';
export { type CalculationResult, NO_DATA, CALCULATION_LABEL, calculate, calculationsFor } from './calculate';
export { type QueryInput, runQuery } from './run';
export { type NumberPropertyDef, CURRENCY_SYMBOL, formatNumber, formatPlainNumber, formatPercent } from './format';
export { calendarDay, dayIndex, dayFromIndex, toInstant, formatDateForDisplay, safeTimeZone, hasTime } from './dates';
