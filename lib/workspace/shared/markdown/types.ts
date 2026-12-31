/**
 * Block model shared by Markdown import/export (notionprd.md §9.3). It mirrors BlockNote 0.58's
 * block JSON closely enough to be written straight into the page's Yjs document
 * (./ydoc.ts) and read back from it, without a BlockNote editor (so it runs in route
 * handlers and tests). Structurally compatible with server/google/blocks.ts `ImportedBlock`.
 */

export interface MdStyles {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
}

export type MdInline =
  | { type: 'text'; text: string; styles?: MdStyles; href?: string }
  | { type: 'mention'; kind: 'page' | 'user' | 'date'; id: string; label: string };

export interface MdBlock {
  /** BlockNote block type: paragraph, heading, bulletListItem, numberedListItem, checkListItem, toggleListItem, quote, codeBlock, image, table, divider, callout, pageLink, toc, tabs, tabPanel, … */
  type: string;
  props?: Record<string, string | number | boolean>;
  content?: MdInline[];
  children?: MdBlock[];
  /** Tables only: rows → cells → inline content. */
  rows?: MdInline[][][];
  /** Tables only: leading header rows (BlockNote `tableHeader` cells). */
  headerRows?: number;
}

/** What a link target in imported Markdown points at. */
export type LinkTarget = { kind: 'page'; id: string; label?: string } | { kind: 'url'; href: string } | null;

export interface ParseOptions {
  /**
   * Resolve a link or image target (already trimmed, not URL-decoded). Return a page for
   * links between imported files, a URL to keep/rewrite it, or null to drop the link
   * (the text is kept). Default: keep http(s)/mailto URLs, drop everything else.
   */
  resolveLink?: (href: string) => LinkTarget;
  /** Same for image sources; return null to replace the image with its alt text. */
  resolveImage?: (src: string) => string | null;
}

export interface SerializeOptions {
  /** Link for a workspace page (page links, @page mentions). Default: no link. */
  pageHref?: (pageId: string) => string | null;
  /** Title for a page link block whose title isn't known from the content. */
  pageTitle?: (pageId: string) => string | null;
  /** Inline database blocks: what to write instead (e.g. a link to the exported CSV). */
  database?: (databaseId: string) => string | null;
}

export const SAFE_URL = /^(https?:|mailto:)/i;
