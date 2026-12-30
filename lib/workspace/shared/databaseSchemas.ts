/**
 * Request bodies for database schema actions that touch more than one database or set
 * server-only fields (two-way relations, sub-items, dependencies). Plain property edits stay
 * client-side (Firestore rules allow `properties` / `propertyOrder` updates with edit access).
 */
import { z } from 'zod';

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'Invalid id');
const name = z.string().trim().min(1).max(100);
const limit = z.number().int().min(1).max(1000).nullish();

export const databaseSchemaActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add_relation'),
    name: name.optional(),
    targetDatabaseId: id,
    twoWay: z.boolean().default(false),
    reverseName: name.optional(),
    limit,
  }),
  z.object({
    action: z.literal('update_relation'),
    propertyId: id,
    twoWay: z.boolean().optional(),
    reverseName: name.optional(),
    limit,
  }),
  z.object({ action: z.literal('delete_property'), propertyId: id }),
  z.object({ action: z.literal('set_sub_items'), enabled: z.boolean() }),
  z.object({ action: z.literal('set_dependencies'), enabled: z.boolean() }),
]);
export type DatabaseSchemaAction = z.input<typeof databaseSchemaActionSchema>;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');

export const recurrenceInputSchema = z
  .object({
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(365).default(1),
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    time: hhmm.default('09:00'),
    timezone: z.string().min(1).max(64),
    enabled: z.boolean().default(true),
  })
  .strict();

/** Row template actions (templates themselves are created through POST /api/ws/pages with isTemplate). */
export const templateActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('instantiate'), templateId: id, title: z.string().max(2000).optional(), properties: z.record(z.string(), z.unknown()).optional() }),
  z.object({ action: z.literal('set_default'), templateId: id.nullable() }),
  z.object({ action: z.literal('set_recurrence'), templateId: id, recurrence: recurrenceInputSchema.nullable() }),
]);
export type TemplateAction = z.input<typeof templateActionSchema>;
