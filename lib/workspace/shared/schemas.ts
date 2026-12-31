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
  /** Under a database: create a row template instead of a row (Phase 3). */
  isTemplate: z.boolean().optional(),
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
  /** Publish to the web (read-only /share/{token}); search-engine indexing always stays off. */
  z.object({ action: z.literal('publish'), enabled: z.boolean(), allowDuplicate: z.boolean().default(false) }),
  /** Record an export in the audit log (the export itself happens in the browser). */
  z.object({ action: z.literal('logExport'), format: z.enum(['markdown', 'csv', 'html', 'pdf']) }),
  /** Snapshot the current content as a named version (also taken before a restore). */
  z.object({ action: z.literal('snapshot'), label: z.string().max(120).optional(), restoringVersionId: z.string().max(64).optional() }),
  /** Count a page view (analytics). */
  z.object({ action: z.literal('view') }),
  /** "AI excluded" (Phase 4, §9.2): inherited by sub-pages. Full access only. */
  z.object({ action: z.literal('aiExclude'), excluded: z.boolean() }),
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

// ---------------------------------------------------------------------------
// Phase 2: comments, teamspaces, preferences
// ---------------------------------------------------------------------------

const commentBody = z.object({
  /** BlockNote blocks from the comment editor. */
  body: z.unknown(),
  text: z.string().max(10_000),
  mentions: z.array(id).max(50).default([]),
});

export const commentActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('createThread'),
    pageId: id,
    /** Client-generated so the comment mark can be placed before the server answers. */
    threadId: id.optional(),
    kind: z.enum(['inline', 'page', 'property']),
    propertyId: z.string().max(64).optional(),
    quote: z.string().max(500).optional(),
    comment: commentBody,
  }),
  z.object({ action: z.literal('addComment'), threadId: id, comment: commentBody }),
  z.object({ action: z.literal('updateComment'), threadId: id, commentId: id, comment: commentBody }),
  z.object({ action: z.literal('deleteComment'), threadId: id, commentId: id }),
  z.object({ action: z.literal('deleteThread'), threadId: id }),
  z.object({ action: z.literal('resolve'), threadId: id, resolved: z.boolean() }),
  z.object({ action: z.literal('react'), threadId: id, commentId: id, emoji: z.string().min(1).max(16), on: z.boolean() }),
]);
export type CommentActionInput = z.input<typeof commentActionSchema>;

export const teamspaceCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  icon: z.string().max(16).default('🏢'),
  description: z.string().max(500).default(''),
  visibility: z.enum(['open', 'closed', 'private']),
  defaultPageRole: z.enum(['full_access', 'can_edit', 'can_comment', 'can_view']).default('can_edit'),
  memberIds: z.array(id).max(500).default([]),
});
export type TeamspaceCreateInput = z.input<typeof teamspaceCreateSchema>;

export const teamspaceActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    name: z.string().trim().min(1).max(80).optional(),
    icon: z.string().max(16).optional(),
    description: z.string().max(500).optional(),
    visibility: z.enum(['open', 'closed', 'private']).optional(),
    defaultPageRole: z.enum(['full_access', 'can_edit', 'can_comment', 'can_view']).optional(),
    /** AI on/off for this teamspace (Phase 4). */
    aiEnabled: z.boolean().optional(),
  }),
  z.object({ action: z.literal('join') }),
  z.object({ action: z.literal('leave') }),
  z.object({ action: z.literal('requestAccess'), message: z.string().max(500).optional() }),
  z.object({ action: z.literal('addMembers'), uids: z.array(id).min(1).max(200), owner: z.boolean().optional() }),
  z.object({ action: z.literal('removeMember'), uid: id }),
  z.object({ action: z.literal('setOwner'), uid: id, owner: z.boolean() }),
]);
export type TeamspaceActionInput = z.input<typeof teamspaceActionSchema>;

export const preferencesSchema = z.object({
  emailImmediate: z.boolean(),
  emailDigest: z.boolean(),
  muted: z.array(z.enum(['mention', 'comment', 'reply', 'assigned', 'reminder', 'share', 'automation', 'ai_done', 'access_request'])).max(20),
});
