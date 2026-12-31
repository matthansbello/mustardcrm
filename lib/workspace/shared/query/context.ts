import { DEFAULT_TIMEZONE } from '../config';
import type { PropertyDef } from '../types';

/** Database schema: property id → definition (`Database.properties`). */
export type Schema = Record<string, PropertyDef>;

/** Everything the query engine needs besides the rows and the schema. */
export interface QueryContext {
  /** uid of the viewer; powers `is_me` / `is_not_me`. */
  currentUserId: string;
  /** "Now" for relative date filters (`within_past_days`, `today`, ...). */
  now: Date;
  /** IANA zone used to turn date-times into calendar days. */
  timezone: string;
  /** Display name for a uid (person sort, grouping labels, search, CSV). Falls back to the uid. */
  userName?: (uid: string) => string;
  /** Title of a related row (relations: sort, search, CSV). Unknown rows render as 'Untitled'. */
  pageTitle?: (pageId: string) => string | undefined;
  /**
   * Label of a linked CRM record as the viewer may see it (crm_link: search, filter, sort).
   * Undefined when not resolved yet; the raw id is used then. Browser only: server-side
   * renders (exports, automations) show ids, never CRM data.
   */
  crmLabel?: (collection: string, id: string) => string | undefined;
}

export function makeContext(partial: Partial<QueryContext> = {}): QueryContext {
  return {
    currentUserId: partial.currentUserId ?? '',
    now: partial.now ?? new Date(),
    timezone: partial.timezone || DEFAULT_TIMEZONE,
    userName: partial.userName,
    pageTitle: partial.pageTitle,
    crmLabel: partial.crmLabel,
  };
}

/** Display name of a uid via the context, falling back to the uid itself. */
export function displayName(uid: string, ctx?: Pick<QueryContext, 'userName'>): string {
  const name = ctx?.userName?.(uid);
  return name && name.trim() ? name : uid;
}
