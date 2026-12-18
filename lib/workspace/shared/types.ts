/**
 * Mustard Workspace data model (Firestore `ws_*` collections). See notionprd.md §3.
 *
 * Conventions (docs/decisions.md):
 *  - Timestamps are ISO-8601 strings, like the CRM, so documents round-trip through JSON
 *    API routes unchanged and sort lexicographically.
 *  - Every document carries workspaceId, createdAt, createdBy, updatedAt, updatedBy.
 *  - Page *content* is never stored in Firestore: it lives in a Yjs document (Storage).
 */

export type ISODate = string;

export interface Audit {
  workspaceId: string;
  createdAt: ISODate;
  createdBy: string;
  updatedAt: ISODate;
  /** uid, or `automation:{id}` / `system` for server writes. */
  updatedBy: string;
}

// ---------------------------------------------------------------------------
// Workspace and membership (§3.1)
// ---------------------------------------------------------------------------

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'guest';
export type MemberStatus = 'active' | 'invited' | 'suspended';

export interface Workspace extends Audit {
  id: string;
  name: string;
  iconUrl?: string;
  domainAllowlist: string[];
  ownerId: string;
  settings: {
    defaultRole: WorkspaceRole;
    aiEnabled: boolean;
    timezone: string;
    integrations: Record<string, unknown>;
  };
}

/** ws_members/{workspaceId}_{uid} */
export interface WorkspaceMember extends Audit {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string | null;
  role: WorkspaceRole;
  teamspaceIds: string[];
  status: MemberStatus;
  /** Server-written; see NotificationPrefs. */
  notificationPrefs?: NotificationPrefs;
}

export type TeamspaceVisibility = 'open' | 'closed' | 'private';

export interface Teamspace extends Audit {
  id: string;
  name: string;
  icon: string;
  description: string;
  visibility: TeamspaceVisibility;
  memberIds: string[];
  /** Teamspace owners manage settings and members (workspace admins always can). */
  ownerIds?: string[];
  defaultPageRole: PageRole;
  sortKey: string;
  archivedAt?: ISODate | null;
}

// ---------------------------------------------------------------------------
// Permissions (§4)
// ---------------------------------------------------------------------------

/** Page-level roles, strongest first. */
export type PageRole = 'full_access' | 'can_edit' | 'can_comment' | 'can_view';

/**
 * A principal is either a uid or a group token:
 *  - `ws:{workspaceId}:member` — every non-guest member of the workspace
 *  - `ts:{teamspaceId}`        — every member of a teamspace (Phase 2)
 */
export type Principal = string;

export interface Permission {
  principal: Principal;
  role: PageRole;
}

/** Effective, server-computed access lists. Each principal appears in exactly one list. */
export interface PageAcl {
  owners: Principal[];
  editors: Principal[];
  commenters: Principal[];
  viewers: Principal[];
}

// ---------------------------------------------------------------------------
// Pages (§3.2)
// ---------------------------------------------------------------------------

export type ParentType = 'workspace' | 'teamspace' | 'page' | 'database';

export interface PageIcon {
  type: 'emoji' | 'image';
  value: string;
}

export interface PageCover {
  /** https URL or `color:{token}` for a built-in flat colour cover. */
  url: string;
  /** 0–100, vertical focus point of the image. */
  positionY: number;
}

export interface PublicShare {
  enabled: boolean;
  token?: string;
  allowDuplicate: boolean;
  indexable: false;
}

export interface Page extends Audit {
  id: string;
  teamspaceId: string | null;
  parentType: ParentType;
  parentId: string | null;
  /** Root → direct parent (page ids only; database rows include the container page). */
  ancestorIds: string[];
  /** Fractional index among siblings (`fractional-indexing`). */
  sortKey: string;
  title: string;
  icon?: PageIcon | null;
  cover?: PageCover | null;
  /** Set when this page is a database row. */
  databaseId: string | null;
  properties: Record<string, PropertyValue>;
  /** Server-written cached formula / rollup values (Phase 4). */
  computed: Record<string, unknown>;
  /** A page that hosts a full-page database. */
  isDatabaseContainer: boolean;
  /** Database hosted by this page, when isDatabaseContainer. */
  containedDatabaseId?: string | null;
  ydocRef: string;
  plainTextPreview: string;
  /** Page ids this page links to (derived on content save; powers backlinks). */
  linkedPageIds: string[];
  /** uids @mentioned in the content (derived on content save). */
  mentionedUserIds: string[];
  acl: PageAcl;
  /** Flattened acl: every principal with at least view access. Used by rules + queries. */
  aclReaders: Principal[];
  /** Flattened acl: owners + editors. Used by rules. */
  aclWriters: Principal[];
  explicitPermissions: Permission[];
  inheritPermissions: boolean;
  publicShare: PublicShare;
  locked: boolean;
  archivedAt: ISODate | null;
  deletedAt: ISODate | null;
  /** When a whole subtree is trashed together, the id of the page the user deleted. */
  deletedWithId?: string | null;
  templateOf?: string | null;
  lastEditedAt: ISODate;
  lastEditedBy: string;
  /** Sequential number for `unique_id` properties (database rows only). */
  rowNumber?: number;
  /** When the last automatic content version was taken (server-written). */
  lastVersionAt?: ISODate | null;
}

/** Fields a client may change directly (enforced by firestore.rules). */
export const CLIENT_EDITABLE_PAGE_FIELDS = [
  'title',
  'icon',
  'cover',
  'properties',
  'sortKey',
  'locked',
  'updatedAt',
  'updatedBy',
  'lastEditedAt',
  'lastEditedBy',
] as const;

// ---------------------------------------------------------------------------
// Databases, properties and views (§3.3)
// ---------------------------------------------------------------------------

export type Color = 'default' | 'gray' | 'brown' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'red';

export interface SelectOption {
  id: string;
  name: string;
  color: Color;
}

export type NumberFormat = 'number' | 'percent' | 'currency';
export type Currency = 'NGN' | 'USD' | 'GBP' | 'EUR';

export type RollupAggregation =
  | 'count'
  | 'count_values'
  | 'unique'
  | 'sum'
  | 'average'
  | 'min'
  | 'max'
  | 'median'
  | 'range'
  | 'earliest'
  | 'latest'
  | 'percent_checked'
  | 'show_original';

export type FormulaType = 'number' | 'text' | 'boolean' | 'date' | 'person' | 'page' | 'list' | 'empty';

interface PropertyBase {
  id: string;
  name: string;
  description?: string;
}

export type PropertyDef =
  | (PropertyBase & { type: 'title' })
  | (PropertyBase & { type: 'text' })
  | (PropertyBase & { type: 'number'; format: NumberFormat; currency?: Currency; decimals?: number })
  | (PropertyBase & { type: 'select' | 'multi_select'; options: SelectOption[] })
  | (PropertyBase & {
      type: 'status';
      groups: { todo: SelectOption[]; inProgress: SelectOption[]; complete: SelectOption[] };
    })
  | (PropertyBase & {
      type: 'date';
      includeTime: boolean;
      dateFormat: 'relative' | 'short' | 'long' | 'iso';
      timezone?: string;
    })
  | (PropertyBase & { type: 'person'; allowMultiple: boolean })
  | (PropertyBase & { type: 'files' })
  | (PropertyBase & { type: 'checkbox' })
  | (PropertyBase & { type: 'url' | 'email' | 'phone' })
  | (PropertyBase & {
      type: 'relation';
      targetDatabaseId: string;
      twoWay: boolean;
      reversePropertyId?: string;
      limit?: number;
    })
  | (PropertyBase & {
      type: 'rollup';
      relationPropertyId: string;
      targetPropertyId: string;
      aggregation: RollupAggregation;
    })
  | (PropertyBase & { type: 'formula'; expression: string; compiled?: string; resultType?: FormulaType })
  | (PropertyBase & { type: 'created_time' | 'created_by' | 'last_edited_time' | 'last_edited_by' })
  | (PropertyBase & { type: 'unique_id'; prefix?: string })
  | (PropertyBase & { type: 'crm_link'; crmCollection: string });

export type PropertyType = PropertyDef['type'];

/** Property types available in Phase 1 (the "+ Add property" menu). */
export const PHASE1_PROPERTY_TYPES = [
  'text',
  'number',
  'select',
  'multi_select',
  'status',
  'date',
  'person',
  'files',
  'checkbox',
  'url',
  'email',
  'phone',
  'created_time',
  'created_by',
  'last_edited_time',
  'last_edited_by',
  'unique_id',
] as const satisfies readonly PropertyType[];

export interface DateValue {
  /** ISO date (`2026-01-31`) or date-time. */
  start: string;
  end?: string | null;
}

export interface FileValue {
  name: string;
  url: string;
  /** Storage path when uploaded to the workspace bucket. */
  storagePath?: string;
  size?: number;
  contentType?: string;
}

/**
 * Stored value of a property on a row (`page.properties[propertyId]`).
 * - title/text/url/email/phone: string
 * - number: number
 * - select/status: option id
 * - multi_select: option ids
 * - date: DateValue
 * - person: uids
 * - files: FileValue[]
 * - checkbox: boolean
 * - relation: page ids
 * Computed types (created_*, last_edited_*, unique_id, formula, rollup) are not stored here.
 */
export type PropertyValue = string | number | boolean | string[] | DateValue | FileValue[] | null;

export interface Database extends Audit {
  id: string;
  containerPageId: string;
  /** True when the database is embedded as a block inside another page. */
  inline: boolean;
  title: string;
  description: string;
  properties: Record<string, PropertyDef>;
  propertyOrder: string[];
  titlePropertyId: string;
  defaultTemplateId?: string | null;
  rowCount: number;
  /** Last allocated `unique_id` number. Server-written. */
  rowCounter: number;
}

// --- Filters / sorts (shared query engine, lib/workspace/shared/query) -----

export type FilterOperator =
  | 'is'
  | 'is_not'
  | 'contains'
  | 'does_not_contain'
  | 'starts_with'
  | 'ends_with'
  | 'is_empty'
  | 'is_not_empty'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'before'
  | 'after'
  | 'on_or_before'
  | 'on_or_after'
  | 'within_past_days'
  | 'within_next_days'
  | 'is_checked'
  | 'is_not_checked'
  | 'is_me'
  | 'is_not_me'
  | 'status_group_is';

export interface FilterCondition {
  kind: 'condition';
  id: string;
  propertyId: string;
  operator: FilterOperator;
  /** string | number | boolean | string[] | date string, depending on property + operator. */
  value?: unknown;
}

export interface FilterGroup {
  kind: 'group';
  id: string;
  conjunction: 'and' | 'or';
  /** Nested groups are allowed up to depth 3 (root = depth 1). */
  children: (FilterCondition | FilterGroup)[];
}

export interface SortSpec {
  propertyId: string;
  direction: 'asc' | 'desc';
}

export type CalculationType =
  | 'none'
  | 'count'
  | 'count_values'
  | 'count_empty'
  | 'count_not_empty'
  | 'percent_empty'
  | 'percent_not_empty'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max'
  | 'median'
  | 'range'
  | 'earliest'
  | 'latest'
  | 'checked'
  | 'unchecked'
  | 'percent_checked';

export type ViewType = 'table' | 'board' | 'calendar' | 'timeline' | 'list' | 'gallery' | 'chart' | 'form';

/** View types available in Phase 1. */
export const PHASE1_VIEW_TYPES = ['table', 'board', 'list'] as const satisfies readonly ViewType[];

export interface DatabaseView extends Audit {
  id: string;
  databaseId: string;
  /** Page that hosts the database; denormalised so rules need a single get(). */
  containerPageId: string;
  name: string;
  type: ViewType;
  sortKey: string;
  filter: FilterGroup | null;
  sorts: SortSpec[];
  groupBy?: { propertyId: string; hideEmpty: boolean; order?: string[] } | null;
  subGroupBy?: { propertyId: string } | null;
  visibleProperties: string[];
  propertyWidths: Record<string, number>;
  calculations: Record<string, CalculationType>;
  board?: { cardPreview: 'none' | 'cover' | 'content'; cardSize: 'small' | 'medium' | 'large' } | null;
  /** How rows open from this view. */
  openPagesIn?: 'side_peek' | 'center_peek' | 'full_page';
}

/** A row as the query engine sees it: the page plus its resolved computed values. */
export interface RowRecord {
  id: string;
  title: string;
  properties: Record<string, PropertyValue>;
  createdAt: ISODate;
  createdBy: string;
  lastEditedAt: ISODate;
  lastEditedBy: string;
  rowNumber?: number;
  sortKey: string;
}

// ---------------------------------------------------------------------------
// Per-user collections
// ---------------------------------------------------------------------------

/** ws_favorites/{uid}_{pageId} and ws_recents/{uid}_{pageId} */
export interface UserPageRef {
  id: string;
  uid: string;
  workspaceId: string;
  pageId: string;
  /** Favorites: order. Recents: last visited ISO time. */
  sortKey: string;
  createdAt: ISODate;
  updatedAt: ISODate;
}

// ---------------------------------------------------------------------------
// Phase 2: collaboration (notionprd.md §3.4, §7)
// ---------------------------------------------------------------------------

/** Per-user notification settings, stored on the member doc (`notificationPrefs`). */
export interface NotificationPrefs {
  /** Email immediately for mentions and assignments. */
  emailImmediate: boolean;
  /** Hourly email digest for everything else (comments, replies, shares, reminders). */
  emailDigest: boolean;
  /** Types that never create in-app notifications. */
  muted: NotificationType[];
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = { emailImmediate: true, emailDigest: true, muted: [] };

export type NotificationType = 'mention' | 'comment' | 'reply' | 'assigned' | 'reminder' | 'share' | 'automation' | 'ai_done' | 'access_request';

/** ws_notifications/{id} — written by the server only. */
export interface WsNotification {
  id: string;
  workspaceId: string;
  recipientId: string;
  type: NotificationType;
  pageId: string | null;
  actorId: string | null;
  /** Short display data so the inbox renders without extra reads. */
  payload: {
    pageTitle?: string;
    text?: string;
    blockId?: string;
    threadId?: string;
    commentId?: string;
    teamspaceId?: string;
    [key: string]: unknown;
  };
  readAt: ISODate | null;
  archivedAt: ISODate | null;
  emailedAt: ISODate | null;
  createdAt: ISODate;
}

export type ActivityKind =
  | 'created'
  | 'edited'
  | 'property_changed'
  | 'moved'
  | 'commented'
  | 'shared'
  | 'published'
  | 'trashed'
  | 'restored'
  | 'renamed'
  | 'version_restored';

/** ws_activity/{id}: the per-page "Updates" feed. */
export interface Activity {
  id: string;
  workspaceId: string;
  pageId: string;
  actorId: string;
  kind: ActivityKind;
  /** e.g. { propertyId, name, from, to } or { title: { from, to } }. */
  diff?: Record<string, unknown> | null;
  at: ISODate;
}

/** ws_versions/{id}: a content snapshot in Storage (versions/{pageId}/{ts}.bin). */
export interface PageVersion {
  id: string;
  workspaceId: string;
  pageId: string;
  storagePath: string;
  createdAt: ISODate;
  createdBy: string;
  label: string | null;
  sizeBytes: number;
}

export type AuditAction =
  | 'page.shared'
  | 'page.published'
  | 'page.unpublished'
  | 'page.trashed'
  | 'page.restored'
  | 'page.purged'
  | 'page.exported'
  | 'page.moved'
  | 'member.joined'
  | 'member.role_changed'
  | 'member.suspended'
  | 'teamspace.created'
  | 'teamspace.updated'
  | 'teamspace.member_added'
  | 'teamspace.member_removed';

/** ws_audit/{id}: workspace audit log, readable by admins. */
export interface AuditEntry {
  id: string;
  workspaceId: string;
  actorId: string;
  action: AuditAction;
  targetId: string | null;
  targetTitle?: string | null;
  details?: Record<string, unknown> | null;
  at: ISODate;
}

/** ws_comment_threads/{threadId} */
export interface CommentThread {
  id: string;
  workspaceId: string;
  pageId: string;
  /** inline: anchored by a comment mark in the Yjs doc; page: page-level discussion; property: on a row property. */
  kind: 'inline' | 'page' | 'property';
  propertyId?: string | null;
  /** Text the thread was created on (inline), for the inbox and the comments panel. */
  quote?: string | null;
  resolved: boolean;
  resolvedAt: ISODate | null;
  resolvedBy: string | null;
  commentCount: number;
  participantIds: string[];
  createdAt: ISODate;
  createdBy: string;
  updatedAt: ISODate;
  deletedAt: ISODate | null;
}

/** ws_comments/{commentId} */
export interface WsComment {
  id: string;
  workspaceId: string;
  pageId: string;
  threadId: string;
  authorId: string;
  /** BlockNote blocks (the comment editor's document). */
  body: unknown;
  /** Plain text of the body, for notifications and search. */
  text: string;
  mentions: string[];
  /** emoji → uids */
  reactions: Record<string, string[]>;
  createdAt: ISODate;
  updatedAt: ISODate;
  deletedAt: ISODate | null;
}

/** ws_presence/{workspaceId}_{uid}: heartbeat for "who's online" and "X is editing". */
export interface Presence {
  workspaceId: string;
  uid: string;
  pageId: string | null;
  /** True while the user is typing in the page or a row's properties. */
  editing: boolean;
  at: ISODate;
}

/** ws_page_stats/{pageId}: lightweight page analytics (server-written). */
export interface PageStats {
  pageId: string;
  workspaceId: string;
  views: number;
  uniqueViewers: number;
  lastViewedAt: ISODate | null;
}
