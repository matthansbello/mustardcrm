/** Filter operators per property type, plus labels for the filter UI. */
import type { FilterOperator, PropertyDef } from '../types';

const TEXT_OPS: FilterOperator[] = ['is', 'is_not', 'contains', 'does_not_contain', 'starts_with', 'ends_with', 'is_empty', 'is_not_empty'];
const NUMBER_OPS: FilterOperator[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'];
const SELECT_OPS: FilterOperator[] = ['is', 'is_not', 'is_empty', 'is_not_empty'];
const STATUS_OPS: FilterOperator[] = ['is', 'is_not', 'status_group_is', 'is_empty', 'is_not_empty'];
const MULTI_SELECT_OPS: FilterOperator[] = ['contains', 'does_not_contain', 'is_empty', 'is_not_empty'];
const PERSON_OPS: FilterOperator[] = ['contains', 'does_not_contain', 'is_me', 'is_not_me', 'is_empty', 'is_not_empty'];
const DATE_OPS: FilterOperator[] = [
  'is',
  'before',
  'after',
  'on_or_before',
  'on_or_after',
  'within_past_days',
  'within_next_days',
  'is_empty',
  'is_not_empty',
];
const CHECKBOX_OPS: FilterOperator[] = ['is_checked', 'is_not_checked'];
const RELATION_OPS: FilterOperator[] = ['contains', 'does_not_contain', 'is_empty', 'is_not_empty'];
const CRM_LINK_OPS: FilterOperator[] = ['contains', 'does_not_contain', 'is_empty', 'is_not_empty'];
const EMPTY_OPS: FilterOperator[] = ['is_empty', 'is_not_empty'];

/** Operators valid for a property, in menu order (the first is the sensible default). */
export function operatorsFor(prop: PropertyDef): FilterOperator[] {
  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return [...TEXT_OPS];
    case 'number':
    case 'unique_id':
      return [...NUMBER_OPS];
    case 'select':
      return [...SELECT_OPS];
    case 'status':
      return [...STATUS_OPS];
    case 'multi_select':
      return [...MULTI_SELECT_OPS];
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return [...PERSON_OPS];
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return [...DATE_OPS];
    case 'checkbox':
      return [...CHECKBOX_OPS];
    case 'relation':
      return [...RELATION_OPS];
    case 'crm_link':
      // Text match on the linked records' labels (as resolved for the viewer).
      return [...CRM_LINK_OPS];
    default:
      return [...EMPTY_OPS];
  }
}

export function defaultOperatorFor(prop: PropertyDef): FilterOperator {
  return operatorsFor(prop)[0];
}

const NO_VALUE_OPS = new Set<FilterOperator>(['is_empty', 'is_not_empty', 'is_checked', 'is_not_checked', 'is_me', 'is_not_me']);

/** Whether the operator takes a value from the user. */
export function operatorNeedsValue(op: FilterOperator): boolean {
  return !NO_VALUE_OPS.has(op);
}

const LABELS: Record<FilterOperator, string> = {
  is: 'Is',
  is_not: 'Is not',
  contains: 'Contains',
  does_not_contain: 'Does not contain',
  starts_with: 'Starts with',
  ends_with: 'Ends with',
  is_empty: 'Is empty',
  is_not_empty: 'Is not empty',
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  before: 'Is before',
  after: 'Is after',
  on_or_before: 'Is on or before',
  on_or_after: 'Is on or after',
  within_past_days: 'Is within the past N days',
  within_next_days: 'Is within the next N days',
  is_checked: 'Is checked',
  is_not_checked: 'Is not checked',
  is_me: 'Is me',
  is_not_me: 'Is not me',
  status_group_is: 'Status group is',
};

/** Menu label for an operator. */
export function operatorLabel(op: FilterOperator, prop?: PropertyDef): string {
  if (op === 'is' && prop && (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'last_edited_time')) {
    return 'Is on';
  }
  return LABELS[op] ?? op;
}
