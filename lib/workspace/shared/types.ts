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
    /** AI usage limits (Phase 4, §9.2). Missing fields fall back to DEFAULT_AI_LIMITS. */
    aiLimits?: Partial<AiLimits>;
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
  /** AI on/off for pages in this teamspace (Phase 4). Missing means on. */
  aiEnabled?: boolean;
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
  /**
   * "AI excluded" (Phase 4, §9.2): no AI feature may send this page's content, or that of
   * any page below it, to a model. Inherited: the server checks the page and its ancestors.
   */
  aiExcluded?: boolean;
  archivedAt: ISODate | null;
  deletedAt: ISODate | null;
  /** When a whole subtree is trashed together, the id of the page the user deleted. */
  deletedWithId?: string | null;
  templateOf?: string | null;
  /**
   * Phase 4: set on every page of a workspace template tree (saved with "Save as template"),
   * to the template's root page id. Such pages are hidden from the sidebar and search.
   */
  workspaceTemplateId?: string | null;
  /** Phase 4: on a workspace template's root page only. */
  workspaceTemplate?: { description: string; savedBy: string; savedAt: ISODate } | null;
  /**
   * A database row template (Phase 3): lives in the database (`databaseId` set) but is not a
   * row. Rows queries skip it; "New" offers it; recurring templates create rows on schedule.
   */
  isTemplate?: boolean;
  /** Recurrence for a row template (server-managed `nextRunAt`). */
  recurrence?: Recurrence | null;
  /** How a row was created, when not by hand (server-written): powers the form_submitted trigger. */
  source?: { kind: 'form' | 'template' | 'recurrence' | 'automation' | 'import'; id?: string | null } | null;
  /**
   * Server-written with automation writes: how many automation steps led to this write.
   * Only meaningful when `updatedBy` is `automation:{id}`; a person's edit counts as depth 0.
   */
  automationDepth?: number;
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
  /** Status targets: share of related pages whose status is in the Complete group. */
  | 'percent_complete'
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
      /** Google Calendar sync for this date property (Phase 3, §8.3); server-managed. */
      syncToGoogleCalendar?: CalendarSyncConfig | null;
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
  /**
   * Links to CRM records (§11, shared/crmLink.ts). The value is an array of record ids only.
   * `crmCollection` must be one of CRM_COLLECTIONS (anything else shows nothing);
   * `displayFields` are whitelisted field keys shown on chips (default per collection).
   */
  | (PropertyBase & { type: 'crm_link'; crmCollection: string; displayFields?: string[] })
  /**
   * Filled by AI from other properties and/or the page content (Phase 4, §9.2.3). The value
   * lives in `properties[id]` like a stored value (text; option id for classify; number;
   * DateValue for extract_date); generation metadata lives in `computed.aiAutofill[id]`.
   */
  | (PropertyBase & {
      type: 'ai_autofill';
      task: AiAutofillTask;
      sourcePropertyIds: string[];
      includePageContent: boolean;
      /** Extra instructions (always for 'custom'). */
      instructions?: string;
      /** Target language for 'translate'. */
      language?: string;
      /** Choices for 'classify' (the value is an option id). */
      options?: SelectOption[];
      /** Re-run when a source changes (debounced). Off: only on demand. */
      autoUpdate: boolean;
    })
  /** Runs automation actions on the row when clicked (Phase 3, §8.2). Not stored on rows. */
  | (PropertyBase & { type: 'button'; label?: string; actions: AutomationAction[] });

export type PropertyType = PropertyDef['type'];

export type AiAutofillTask =
  | 'summary'
  | 'keywords'
  | 'classify'
  | 'sentiment'
  | 'translate'
  | 'extract_number'
  | 'extract_date'
  | 'custom';

/** Server-written generation metadata for one ai_autofill property, in `computed.aiAutofill`. */
export interface AiAutofillMeta {
  /** Hash of the inputs the value was generated from (skips needless re-runs). */
  sourceHash: string;
  generatedAt: ISODate;
  error?: string | null;
}

// ---------------------------------------------------------------------------
// AI (Phase 4, §9.2)
// ---------------------------------------------------------------------------

export interface AiLimits {
  /** Tokens (input + output) one member may use per calendar month. 0 = no AI for members. */
  userMonthlyTokens: number;
  /** Tokens the whole workspace may use per calendar month. */
  workspaceMonthlyTokens: number;
  /** Requests one member may make per minute. */
  perMinute: number;
}

export type AiFeature =
  | 'editor'
  | 'generate_page'
  | 'generate_database'
  | 'generate_rows'
  | 'generate_formula'
  | 'smart_search'
  | 'autofill'
  | 'ask'
  | 'embed'
  | 'agent'
  | 'meeting_notes'
  | 'image';

export interface AiUsageCounters {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated from AI_PRICES at the time of each call. */
  costUsd: number;
}

/**
 * ws_ai_usage/{workspaceId}_{uid}_{YYYY-MM} (per member) and
 * ws_ai_usage/{workspaceId}__workspace_{YYYY-MM} (whole workspace). Server-only writes.
 */
export interface AiUsageDoc extends AiUsageCounters {
  workspaceId: string;
  /** Null on the workspace total. */
  uid: string | null;
  /** YYYY-MM in the workspace time zone. */
  month: string;
  byFeature: Partial<Record<AiFeature, AiUsageCounters>>;
  updatedAt: ISODate;
}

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
  /** Reminder before `start` (Phase 3). Turned into a ws_reminders doc by the server. */
  reminder?: ReminderSpec | null;
}

/**
 * When to remind. `minutesBefore` counts back from the start (for an all-day date, from
 * `atTime` on that day, default 09:00 in the workspace timezone). 0 = at the time.
 */
export interface ReminderSpec {
  minutesBefore: number;
  /** HH:mm for all-day dates. */
  atTime?: string;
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
  /**
   * Sub-items (§8.1): a two-way self-relation. `parentPropertyId` holds the parent row (limit
   * 1) and `childrenPropertyId` its sub-items. Tables show sub-items nested under parents.
   */
  subItems?: { parentPropertyId: string; childrenPropertyId: string } | null;
  /** Dependencies (§8.1): a two-way self-relation "Blocked by" / "Blocking". */
  dependencies?: { blockedByPropertyId: string; blockingPropertyId: string } | null;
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

/** All view types (Phase 3). */
export const ALL_VIEW_TYPES = ['table', 'board', 'list', 'calendar', 'timeline', 'gallery', 'chart', 'form'] as const satisfies readonly ViewType[];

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
  calendar?: CalendarViewConfig | null;
  timeline?: TimelineViewConfig | null;
  gallery?: GalleryViewConfig | null;
  chart?: ChartViewConfig | null;
  form?: FormViewConfig | null;
}

// --- Phase 3 view settings (§3.3, §8.1) -------------------------------------

export interface CalendarViewConfig {
  /** A date property (or created/last edited time). */
  datePropertyId: string;
  mode: 'month' | 'week';
  showWeekends: boolean;
}

export interface TimelineViewConfig {
  startPropertyId: string;
  /** Optional separate end property; otherwise the start property's `end`. */
  endPropertyId?: string | null;
  zoom: 'day' | 'week' | 'month' | 'quarter';
  /** Draw arrows for the database's dependencies relation. */
  showDependencies: boolean;
  /** Properties shown in the left-hand table. */
  tableProperties?: string[];
}

export interface GalleryViewConfig {
  cardPreview: 'none' | 'cover' | 'content' | 'files';
  /** Files property used when cardPreview is 'files'. */
  filesPropertyId?: string | null;
  cardSize: 'small' | 'medium' | 'large';
  fitImage: boolean;
}

export type ChartAggregation = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'median';

export interface ChartViewConfig {
  chartType: 'bar' | 'line' | 'donut';
  /** Category axis: select / status / person / checkbox / date (bucketed) property. */
  xPropertyId: string;
  /** For dates: how to bucket. */
  dateBucket?: 'day' | 'week' | 'month' | 'quarter' | 'year';
  yAggregation: ChartAggregation;
  /** Number property aggregated (ignored for 'count'). */
  yPropertyId?: string | null;
  /** Optional series split (stacked bars / multiple lines). */
  groupPropertyId?: string | null;
}

export interface FormField {
  propertyId: string;
  /** Question text; defaults to the property name. */
  label?: string;
  description?: string;
  required: boolean;
}

export interface FormViewConfig {
  title: string;
  description: string;
  fields: FormField[];
  /** Anyone with the link can submit (no sign-in). Submissions still create rows. */
  isPublic: boolean;
  /** Server-generated when the form is made public; looked up by the public route. */
  publicToken?: string | null;
  submitMessage: string;
  /** Allow file uploads for files properties (public forms upload through the server). */
  allowFileUploads: boolean;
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
  | 'teamspace.member_removed'
  // Phase 4 (import / export / templates / archive)
  | 'page.imported'
  | 'page.archived'
  | 'page.unarchived'
  | 'template.saved'
  | 'template.deleted'
  | 'workspace.exported'
  // Phase 4 (AI)
  | 'page.ai_excluded'
  | 'workspace.ai_settings'
  /** A workspace-agent write the user confirmed / undid (details.actionId → ws_ai_actions). */
  | 'ai.agent_action'
  | 'ai.agent_undo'
  /** Admin rebuilt the Ask-the-workspace search index. */
  | 'ai.index_rebuilt';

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

// ---------------------------------------------------------------------------
// Phase 3: work management, automations, Google integrations (§3.5, §8)
// ---------------------------------------------------------------------------

/** Server-derived, query-friendly fields on `page.computed` (clients can't write them). */
export interface PageComputed {
  /** Everyone in any person property of a row: powers My Tasks. */
  assigneeIds?: string[];
  /** Start of the row's due date (first date property named like "Due", else the first date property). */
  dueAt?: string | null;
  /** Whether the row's status is in the Complete group (or its first checkbox is ticked). */
  done?: boolean;
  /** Formula property id → value as the query engine sees it (`formulaValueToQueryValue`); Phase 4. */
  formulas?: Record<string, number | string | boolean | string[] | null>;
  /** Formula property id → error message for formulas that failed on this row. */
  formulaErrors?: Record<string, string>;
  /** Some formula of the database calls now()/today(): re-evaluated by the nightly job. */
  timeDependent?: boolean;
  [key: string]: unknown;
}

/**
 * Recurrence of a row template. Times are wall-clock in `timezone`.
 * - daily: every `interval` days
 * - weekly: on `weekdays` (0 = Sunday) every `interval` weeks
 * - monthly: on `dayOfMonth` (1–31, clamped to the month's length) every `interval` months
 */
export interface Recurrence {
  frequency: 'daily' | 'weekly' | 'monthly';
  interval: number;
  weekdays?: number[];
  dayOfMonth?: number;
  /** HH:mm */
  time: string;
  timezone: string;
  /** Server-written: next time a row is created. */
  nextRunAt?: ISODate | null;
  lastRunAt?: ISODate | null;
  enabled: boolean;
}

/** ws_reminders/{id}: server-written; read by the people it reminds. */
export interface Reminder {
  id: string;
  workspaceId: string;
  pageId: string;
  /** Set for date-property reminders. */
  propertyId?: string | null;
  /** Set for inline @date reminders in page content. */
  blockId?: string | null;
  userIds: string[];
  fireAt: ISODate;
  firedAt: ISODate | null;
  /** Shown in the notification. */
  label: string;
  createdAt: ISODate;
  updatedAt: ISODate;
}

// --- Automations (§8.2) -----------------------------------------------------

export type AutomationTrigger =
  | { type: 'page_added' }
  | { type: 'property_edited'; propertyId: string; condition?: FilterCondition | null }
  | { type: 'date_arrives'; propertyId: string; offsetDays?: number; time?: string }
  | { type: 'scheduled'; cron: string; timezone: string }
  | { type: 'form_submitted'; viewId?: string | null }
  | { type: 'button_clicked'; propertyId?: string | null }
  | { type: 'webhook' };

/**
 * A value an action writes. `trigger_user` = whoever caused the run; `now`/`today` resolve at
 * run time; `relation_add` appends page ids to a relation.
 */
export type ActionValue =
  | { kind: 'literal'; value: PropertyValue }
  | { kind: 'trigger_user' }
  | { kind: 'now' }
  | { kind: 'today'; offsetDays?: number }
  | { kind: 'clear' }
  | { kind: 'relation_add'; pageIds: string[] }
  | { kind: 'trigger_page' };

export type AutomationAction =
  | { type: 'set_properties'; values: Record<string, ActionValue> }
  | { type: 'add_page'; databaseId: string; templateId?: string | null; title?: string; values?: Record<string, ActionValue> }
  | { type: 'edit_pages'; databaseId: string; filter: FilterGroup | null; values: Record<string, ActionValue> }
  | { type: 'notify'; userIds: string[]; includePersonPropertyIds?: string[]; message: string }
  | { type: 'send_email'; to: string[]; includePersonPropertyIds?: string[]; subject: string; body: string }
  | { type: 'google_chat'; webhookId: string; message: string }
  | { type: 'google_calendar_event'; calendarId: string; datePropertyId: string; titleTemplate?: string; addMeet?: boolean; attendeePropertyIds?: string[] }
  | { type: 'webhook'; url: string; includeProperties: boolean }
  | { type: 'ai_autofill'; propertyIds: string[] }
  | { type: 'duplicate_page' }
  | { type: 'archive_page' };

/** ws_automations/{id}: written through /api/ws/automations (server-validated). */
export interface Automation extends Audit {
  id: string;
  databaseId: string;
  /** Denormalised so rules need one get() (same as views). */
  containerPageId: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  conditions: FilterGroup | null;
  actions: AutomationAction[];
  runCount: number;
  lastRunAt: ISODate | null;
  lastError: string | null;
  /** Server-only: hashed secret for webhook triggers (the URL is shown once). */
  webhookSecretHash?: string | null;
  /** Server-written for scheduled / date triggers. */
  nextRunAt?: ISODate | null;
}

/** ws_automation_runs/{id}: run log (kept 30 days). */
export interface AutomationRun {
  id: string;
  workspaceId: string;
  automationId: string;
  databaseId: string;
  containerPageId: string;
  pageId: string | null;
  status: 'success' | 'failed' | 'skipped';
  error: string | null;
  /** Trigger payload kept for retries. */
  triggerType: AutomationTrigger['type'];
  actorId: string | null;
  depth: number;
  startedAt: ISODate;
  finishedAt: ISODate | null;
  /** Set when this run is a retry of another. */
  retryOf?: string | null;
}

/** Writes made by automations carry this in `updatedBy`. */
export const automationActor = (automationId: string) => `automation:${automationId}`;

/** Loop guard: automation-caused writes deeper than this are not acted on (§8.2). */
export const MAX_AUTOMATION_DEPTH = 5;

// --- Google integrations (§3.5, §8.3) ----------------------------------------

export type GoogleFeature = 'calendar' | 'drive' | 'sheets' | 'gmail' | 'directory';

/** ws_integrations/{uid}_google: connection status, readable by its owner. Tokens live in ws_secrets_oauth. */
export interface WsIntegration {
  id: string;
  uid: string;
  workspaceId: string;
  provider: 'google';
  email: string;
  scopes: string[];
  features: GoogleFeature[];
  status: 'connected' | 'error' | 'revoked';
  connectedAt: ISODate;
  lastSyncAt: ISODate | null;
  lastError: string | null;
}

/** Per date property: which calendar rows sync to (stored on the property definition). */
export interface CalendarSyncConfig {
  enabled: boolean;
  /** The Google account (workspace member) whose token is used. */
  ownerUid: string;
  calendarId: string;
  calendarName?: string;
  direction: 'push' | 'two_way';
  addAssigneesAsAttendees: boolean;
  /** Generate a Google Meet link for rows where this checkbox/select says it's a meeting (optional). */
  meetPropertyId?: string | null;
}

/** ws_calendar_links/{pageId}_{propertyId}: server-only mapping row ↔ event. */
export interface CalendarLink {
  id: string;
  workspaceId: string;
  pageId: string;
  databaseId: string;
  propertyId: string;
  calendarId: string;
  googleEventId: string;
  etag: string;
  lastSyncedAt: ISODate;
  direction: 'push' | 'two_way';
}

/** ws_chat_webhooks/{id}: a Google Chat incoming webhook (URL is server-only; see rules). */
export interface ChatWebhook {
  id: string;
  workspaceId: string;
  name: string;
  /** Scope: a teamspace or a database. */
  teamspaceId: string | null;
  databaseId: string | null;
  createdAt: ISODate;
  createdBy: string;
}

// --- Templates (§8.1) ---------------------------------------------------------

/** Card shown in the template gallery. Definitions live in lib/workspace/shared/templates. */
export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: 'projects' | 'meetings' | 'docs' | 'content' | 'education' | 'planning';
}

