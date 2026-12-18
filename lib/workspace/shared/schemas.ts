/**
 * Zod schemas for workspace API request bodies. Shared so the client can type its calls
 * with `z.input<...>` and the server validates with `.parse`.
 */
import { z } from 'zod';

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'Invalid id');
const sortKey = z.string().min(1).max(256);

export const pageIconSchema = z.object({
  type: z.enum(['emoji', 'image']),
  value: z.string().min(1).max(2048),
});

export const parentRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('teamspace'), id }),
  z.object({ type: z.literal('private') }),
  z.object({ type: z.literal('page'), id }),
  z.object({ type: z.literal('database'), id }),
]);
export type ParentRef = z.infer<typeof parentRefSchema>;

export const createPageSchema = z.object({
  parent: parentRefSchema,
  kind: z.enum(['page', 'database']).default('page'),
  /** For kind 'database' under a page: embed it in the host page instead of creating a child page. */
  inline: z.boolean().optional(),
  title: z.string().max(2000).optional(),
  icon: pageIconSchema.nullish(),
  sortKey: sortKey.optional(),
  /** Initial property values for a database row. */
  properties: z.record(z.string(), z.unknown()).optional(),
});
export type CreatePageInput = z.input<typeof createPageSchema>;

const permissionSchema = z.object({
  principal: z.string().min(1).max(200),
  role: z.enum(['full_access', 'can_edit', 'can_comment', 'can_view']),
});

export const pageActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('move'), parent: parentRefSchema, sortKey: sortKey.optional() }),
  z.object({ action: z.literal('duplicate') }),
  z.object({ action: z.literal('trash') }),
  z.object({ action: z.literal('restore') }),
  z.object({ action: z.literal('archive') }),
  z.object({ action: z.literal('unarchive') }),
  z.object({ action: z.literal('purge') }),
  z.object({
    action: z.literal('permissions'),
    explicitPermissions: z.array(permissionSchema).max(200),
    inheritPermissions: z.boolean(),
  }),
]);
export type PageActionInput = z.input<typeof pageActionSchema>;

export const createRowsSchema = z.object({
  rows: z
    .array(
      z.object({
        title: z.string().max(2000).default(''),
        properties: z.record(z.string(), z.unknown()).default({}),
        sortKey: sortKey.optional(),
      })
    )
    .min(1)
    .max(500),
});
export type CreateRowsInput = z.input<typeof createRowsSchema>;
