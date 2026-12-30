/**
 * Installable project templates (notionprd.md §8.1): the definition format.
 *
 * A template is a plain, JSON-serialisable object. Everything inside it refers to everything
 * else by **local keys** (page keys, database keys, property keys, option keys, row keys);
 * `resolveTemplate` (./resolve.ts) turns those into real ids at install time and
 * `validateTemplate` (./validate.ts) checks that every key resolves.
 *
 * Shape:
 *   root page ─┬─ content blocks (may embed databases / link sub-pages)
 *              ├─ sub-pages (each with content and their own children)
 *              └─ databases (full-page children, or inline in their host page)
 *                   ├─ properties (title is implicit, key `title`)
 *                   ├─ views
 *                   ├─ sample rows (values by property key, relations by row key)
 *                   └─ row templates (optionally recurring)
 */
import type {
  CalculationType,
  ChartAggregation,
  Color,
  Currency,
  FilterOperator,
  NumberFormat,
  RollupAggregation,
  TemplateSummary,
  ViewType,
} from '../types';

// ---------------------------------------------------------------------------
// Content blocks
// ---------------------------------------------------------------------------

export interface TplInline {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** External link (https://…). */
  href?: string;
}

/** Inline text: a plain string, or styled runs. */
export type TplText = string | TplInline[];

export type CalloutTone = 'default' | 'blue' | 'green' | 'yellow' | 'red' | 'purple';

export type TplBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: TplText }
  | { type: 'paragraph'; text?: TplText }
  | { type: 'bullet'; text: TplText; children?: TplBlock[] }
  | { type: 'numbered'; text: TplText; children?: TplBlock[] }
  | { type: 'check'; text: TplText; checked?: boolean }
  | { type: 'toggle'; text: TplText; children?: TplBlock[] }
  | { type: 'callout'; text: TplText; emoji?: string; tone?: CalloutTone }
  | { type: 'quote'; text: TplText }
  | { type: 'divider' }
  | { type: 'toc' }
  /** Embeds a database created by this template (inline database, or a linked view of a full-page one). */
  | { type: 'database'; database: string }
  /** Links to a page created by this template (sub-page or full-page database container). */
  | { type: 'pageLink'; page: string };

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

export interface TplOption {
  key: string;
  name: string;
  color: Color;
}

interface TplPropertyBase {
  /** Unique within the database. `title` is reserved for the title property. */
  key: string;
  name: string;
  description?: string;
}

export type TplProperty =
  | (TplPropertyBase & {
      type: 'text' | 'files' | 'checkbox' | 'url' | 'email' | 'phone' | 'created_time' | 'created_by' | 'last_edited_time' | 'last_edited_by';
    })
  | (TplPropertyBase & { type: 'number'; format?: NumberFormat; currency?: Currency; decimals?: number })
  | (TplPropertyBase & { type: 'select' | 'multi_select'; options: TplOption[] })
  | (TplPropertyBase & { type: 'status'; groups: { todo: TplOption[]; inProgress: TplOption[]; complete: TplOption[] } })
  | (TplPropertyBase & { type: 'date'; includeTime?: boolean; dateFormat?: 'relative' | 'short' | 'long' | 'iso' })
  | (TplPropertyBase & { type: 'person'; allowMultiple?: boolean })
  | (TplPropertyBase & {
      type: 'relation';
      /** Database key (may be the same database: a self-relation). */
      target: string;
      /** Two-way: key of the paired relation property in the target database (which must point back). */
      reverse?: string;
      limit?: number;
    })
  | (TplPropertyBase & {
      type: 'rollup';
      /** Key of a relation property in the same database. */
      relation: string;
      /** Key of a property in the relation's target database. */
      target: string;
      aggregation: RollupAggregation;
    })
  | (TplPropertyBase & { type: 'unique_id'; prefix?: string });

// ---------------------------------------------------------------------------
// Row values
// ---------------------------------------------------------------------------

/** A date relative to the install day, so sample calendars and timelines start around "now". */
export interface TplDate {
  offsetDays: number;
  /** Optional end (date range), relative to the install day. */
  endOffsetDays?: number;
  /** HH:mm; makes the value a date-time (local wall-clock time, no zone). */
  time?: string;
}

/**
 * Stored value by property type:
 * - title/text/url/email/phone: string · number: number · checkbox: boolean
 * - select/status: option key · multi_select: option keys
 * - date: TplDate · relation: row keys of the target database
 * - person: `'me'` (the installer) or `['me']`
 */
export type TplValue = string | number | boolean | string[] | TplDate | null;

export interface TplRow {
  /** Needed only when another row relates to this one. */
  key?: string;
  title: string;
  icon?: string;
  values?: Record<string, TplValue>;
  content?: TplBlock[];
}

/** Recurrence of a row template (times are wall-clock in `timezone`, default the workspace's). */
export interface TplRecurrence {
  frequency: 'daily' | 'weekly' | 'monthly';
  interval: number;
  weekdays?: number[];
  dayOfMonth?: number;
  time: string;
  timezone?: string;
  enabled: boolean;
}

export interface TplRowTemplate extends TplRow {
  key: string;
  recurrence?: TplRecurrence;
  /** Offered first by "New" (`database.defaultTemplateId`). */
  isDefault?: boolean;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface TplFilterCondition {
  property: string;
  operator: FilterOperator;
  /** Option keys for select / status / multi_select; status group names for `status_group_is`. */
  value?: unknown;
}

export interface TplView {
  name: string;
  type: ViewType;
  /** Property keys shown, in order (default: every property). `title` is always first. */
  visible?: string[];
  filter?: { conjunction: 'and' | 'or'; conditions: TplFilterCondition[] };
  sorts?: { property: string; direction: 'asc' | 'desc' }[];
  groupBy?: string;
  hideEmptyGroups?: boolean;
  calculations?: Record<string, CalculationType>;
  propertyWidths?: Record<string, number>;
  openPagesIn?: 'side_peek' | 'center_peek' | 'full_page';
  board?: { cardPreview: 'none' | 'cover' | 'content'; cardSize: 'small' | 'medium' | 'large' };
  calendar?: { date: string; mode?: 'month' | 'week'; showWeekends?: boolean };
  timeline?: { start: string; end?: string; zoom: 'day' | 'week' | 'month' | 'quarter'; showDependencies?: boolean; tableProperties?: string[] };
  gallery?: { cardPreview: 'none' | 'cover' | 'content' | 'files'; filesProperty?: string; cardSize: 'small' | 'medium' | 'large'; fitImage?: boolean };
  chart?: {
    chartType: 'bar' | 'line' | 'donut';
    x: string;
    dateBucket?: 'day' | 'week' | 'month' | 'quarter' | 'year';
    yAggregation: ChartAggregation;
    y?: string;
    group?: string;
  };
  form?: {
    title: string;
    description: string;
    fields: { property: string; label?: string; description?: string; required: boolean }[];
    submitMessage: string;
    allowFileUploads?: boolean;
  };
}

// ---------------------------------------------------------------------------
// Databases and pages
// ---------------------------------------------------------------------------

export interface TplDatabase {
  kind: 'database';
  key: string;
  title: string;
  icon?: string;
  description?: string;
  /**
   * Embedded in the host page (no page of its own). The host page's content must contain a
   * `database` block for it, otherwise the installer appends one.
   */
  inline?: boolean;
  /** Name of the title property (key `title`). Default "Name". */
  titleName?: string;
  properties: TplProperty[];
  /** Self-relation pair used for nested sub-items (parent should have limit 1). */
  subItems?: { parent: string; children: string };
  /** Self-relation pair for dependencies. */
  dependencies?: { blockedBy: string; blocking: string };
  /** First view is the default. At least one. */
  views: TplView[];
  rows?: TplRow[];
  rowTemplates?: TplRowTemplate[];
}

export interface TplPage {
  kind: 'page';
  key: string;
  title: string;
  icon?: string;
  content?: TplBlock[];
  children?: TplNode[];
}

export type TplNode = TplPage | TplDatabase;

export interface TemplateDefinition extends TemplateSummary {
  /** Bump when the definition changes in a way worth tracking. */
  version: number;
  /** The page created at the install location; everything else lives below it. */
  root: TplPage;
}
