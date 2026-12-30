/**
 * Zod schemas for the automations API (/api/ws/automations). Shapes mirror
 * AutomationTrigger / AutomationAction / ActionValue in ./types.ts.
 */
import { z } from 'zod';
import type { AutomationAction, AutomationTrigger, FilterCondition, FilterGroup } from './types';

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'Invalid id');
const propId = z.string().min(1).max(64);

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
] as const;

export const filterConditionSchema: z.ZodType<FilterCondition> = z.object({
  kind: z.literal('condition'),
  id: z.string().min(1).max(64),
  propertyId: propId,
  operator: z.enum(FILTER_OPERATORS),
  value: z.unknown().optional(),
});

export const filterGroupSchema: z.ZodType<FilterGroup> = z.lazy(() =>
  z.object({
    kind: z.literal('group'),
    id: z.string().min(1).max(64),
    conjunction: z.enum(['and', 'or']),
    children: z.array(z.union([filterConditionSchema, filterGroupSchema])).max(50),
  })
);

const dateValueSchema = z.object({ start: z.string().max(40), end: z.string().max(40).nullish() });
const fileValueSchema = z.object({ name: z.string().max(500), url: z.string().max(2048), storagePath: z.string().max(500).optional(), size: z.number().optional(), contentType: z.string().max(200).optional() });

const propertyValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(200),
  dateValueSchema,
  z.array(fileValueSchema).max(50),
]);

export const actionValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('literal'), value: propertyValueSchema }),
  z.object({ kind: z.literal('trigger_user') }),
  z.object({ kind: z.literal('now') }),
  z.object({ kind: z.literal('today'), offsetDays: z.number().int().min(-3650).max(3650).optional() }),
  z.object({ kind: z.literal('clear') }),
  z.object({ kind: z.literal('relation_add'), pageIds: z.array(id).max(100) }),
  z.object({ kind: z.literal('trigger_page') }),
]);

const valuesSchema = z.record(propId, actionValueSchema).refine((v) => Object.keys(v).length <= 50, 'Too many properties in one action.');
const text = (max: number) => z.string().max(max);

export const automationActionSchema: z.ZodType<AutomationAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_properties'), values: valuesSchema }),
  z.object({ type: z.literal('add_page'), databaseId: id, templateId: id.nullish(), title: text(2000).optional(), values: valuesSchema.optional() }),
  z.object({ type: z.literal('edit_pages'), databaseId: id, filter: filterGroupSchema.nullable(), values: valuesSchema }),
  z.object({ type: z.literal('notify'), userIds: z.array(id).max(50), includePersonPropertyIds: z.array(propId).max(10).optional(), message: text(1000) }),
  z.object({ type: z.literal('send_email'), to: z.array(z.string().max(320)).max(20), includePersonPropertyIds: z.array(propId).max(10).optional(), subject: text(200), body: text(10_000) }),
  z.object({ type: z.literal('google_chat'), webhookId: id, message: text(4000) }),
  z.object({
    type: z.literal('google_calendar_event'),
    calendarId: z.string().min(1).max(300),
    datePropertyId: propId,
    titleTemplate: text(500).optional(),
    addMeet: z.boolean().optional(),
    attendeePropertyIds: z.array(propId).max(10).optional(),
  }),
  z.object({ type: z.literal('webhook'), url: z.string().min(1).max(2000), includeProperties: z.boolean() }),
  z.object({ type: z.literal('ai_autofill'), propertyIds: z.array(propId).min(1).max(20) }),
  z.object({ type: z.literal('duplicate_page') }),
  z.object({ type: z.literal('archive_page') }),
]);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');

export const automationTriggerSchema: z.ZodType<AutomationTrigger> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('page_added') }),
  z.object({ type: z.literal('property_edited'), propertyId: propId, condition: filterConditionSchema.nullish() }),
  z.object({ type: z.literal('date_arrives'), propertyId: propId, offsetDays: z.number().int().min(-365).max(365).optional(), time: hhmm.optional() }),
  z.object({ type: z.literal('scheduled'), cron: z.string().min(9).max(120), timezone: z.string().min(1).max(64) }),
  z.object({ type: z.literal('form_submitted'), viewId: id.nullish() }),
  z.object({ type: z.literal('button_clicked'), propertyId: propId.nullish() }),
  z.object({ type: z.literal('webhook') }),
]);

export const MAX_ACTIONS = 20;

export const automationCreateSchema = z.object({
  databaseId: id,
  name: z.string().trim().max(120).default(''),
  enabled: z.boolean().default(true),
  trigger: automationTriggerSchema,
  conditions: filterGroupSchema.nullable().default(null),
  actions: z.array(automationActionSchema).min(1, 'Add at least one action.').max(MAX_ACTIONS),
});
export type AutomationCreateInput = z.input<typeof automationCreateSchema>;

export const automationActionRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    name: z.string().trim().max(120).optional(),
    trigger: automationTriggerSchema.optional(),
    conditions: filterGroupSchema.nullable().optional(),
    actions: z.array(automationActionSchema).min(1, 'Add at least one action.').max(MAX_ACTIONS).optional(),
    enabled: z.boolean().optional(),
  }),
  z.object({ action: z.literal('setEnabled'), enabled: z.boolean() }),
  /** New secret for a webhook trigger (the old URL stops working). */
  z.object({ action: z.literal('rotateSecret') }),
  z.object({ action: z.literal('delete') }),
]);
export type AutomationActionRequest = z.input<typeof automationActionRequestSchema>;

export const automationPreviewSchema = z.object({
  databaseId: id,
  filter: filterGroupSchema.nullable(),
});
export type AutomationPreviewInput = z.input<typeof automationPreviewSchema>;

export const automationRunButtonSchema = z.union([
  /** A button property on a row. */
  z.object({ kind: z.literal('property'), pageId: id, propertyId: propId }),
  /** A button_clicked automation run on a row. */
  z.object({ kind: z.literal('automation'), pageId: id, automationId: id }),
  /** A button block in a page (actions live in the page content). */
  z.object({ kind: z.literal('block'), pageId: id, label: z.string().max(120).optional(), actions: z.array(automationActionSchema).min(1).max(MAX_ACTIONS) }),
]);
export type AutomationRunButtonInput = z.input<typeof automationRunButtonSchema>;
