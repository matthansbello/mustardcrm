/**
 * Offline read of recently opened pages (notionprd.md §9.3 PWA). Pure rules shared by the
 * browser store (lib/workspace/client/offline) and tests:
 *  - entries are keyed by uid + page id and only ever listed for that uid;
 *  - each person keeps at most OFFLINE_MAX_PAGES copies (least recently opened evicted);
 *  - saved HTML is re-sanitised with an allowlist before it's shown.
 */

export const OFFLINE_MAX_PAGES = 20;
/** Saved copies larger than this (rendered HTML) are skipped rather than truncated. */
export const OFFLINE_MAX_HTML = 750_000;

export interface OfflinePageEntry {
  /** `${uid}:${pageId}` */
  key: string;
  uid: string;
  pageId: string;
  workspaceId: string;
  title: string;
  /** Emoji icon only (uploaded icons need the network). */
  emoji: string | null;
  kind: 'page' | 'database' | 'row';
  /** BlockNote's lossy HTML export of the page content ('' for databases). */
  html: string;
  /** When the page was last opened / saved on this device (ms). */
  savedAt: number;
  /** The page's own lastEditedAt when it was saved. */
  lastEditedAt: string | null;
}

export const offlineKey = (uid: string, pageId: string) => `${uid}:${pageId}`;

/** This person's entries, most recently opened first. */
export function entriesFor(entries: OfflinePageEntry[], uid: string): OfflinePageEntry[] {
  return entries.filter((e) => e.uid === uid && e.key === offlineKey(uid, e.pageId)).sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Keys to delete after saving: anything belonging to someone else (another person used
 * this browser) and this person's entries beyond the newest `max`.
 */
export function planEviction(entries: OfflinePageEntry[], uid: string, max = OFFLINE_MAX_PAGES): string[] {
  const mine = entriesFor(entries, uid);
  const keep = new Set(mine.slice(0, max).map((e) => e.key));
  return entries.filter((e) => !keep.has(e.key)).map((e) => e.key);
}

// --- HTML allowlist -------------------------------------------------------------------

export const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'figure', 'figcaption', 'mark', 'sub', 'sup',
  'input', 'label', 'details', 'summary',
]);

/** Elements removed together with their content. */
export const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'video', 'audio', 'source', 'link', 'meta']);

const ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'width', 'height']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan']),
  input: new Set(['type', 'checked', 'disabled']),
  ol: new Set(['start']),
};

export function isAllowedAttribute(tag: string, attr: string): boolean {
  return !!ALLOWED_ATTRS[tag]?.has(attr.toLowerCase());
}

/** http(s), mailto, tel and same-origin relative URLs only (no javascript:, data:, blob:). */
export function isSafeUrl(url: string, kind: 'href' | 'src' = 'href'): boolean {
  const u = url.trim();
  if (!u) return false;
  if (u.startsWith('/') && !u.startsWith('//')) return true;
  if (u.startsWith('#')) return kind === 'href';
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  if (!m) return false;
  const scheme = m[1].toLowerCase();
  if (kind === 'src') return scheme === 'https';
  return scheme === 'https' || scheme === 'http' || scheme === 'mailto' || scheme === 'tel';
}

/** Checkbox inputs only (check lists); anything else is dropped. */
export function isAllowedInput(type: string | null): boolean {
  return (type || '').toLowerCase() === 'checkbox';
}
