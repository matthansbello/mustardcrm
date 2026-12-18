/**
 * Derived data extracted from a page's Yjs document (plain text, links, mentions,
 * inline databases), plus snapshot id-remapping for duplicates. Framework-free:
 * shared by the Next.js routes, the collab server and Cloud Functions.
 */
import * as Y from 'yjs';
import { PREVIEW_CHARS, YDOC_FRAGMENT } from '../shared/config';

// ---------------------------------------------------------------------------
// Derived data
// ---------------------------------------------------------------------------

export interface DerivedContent {
  plainText: string;
  plainTextPreview: string;
  linkedPageIds: string[];
  mentionedUserIds: string[];
  inlineDatabaseIds: string[];
}

const PAGE_HREF = /\/w\/[A-Za-z0-9_-]+\/p\/([A-Za-z0-9_-]+)/g;
const BLOCK_ELEMENTS = new Set(['blockContainer', 'blockGroup']);

/**
 * Walk the BlockNote/y-prosemirror tree: `blockGroup > blockContainer > <block> > text`.
 * Custom blocks/inline content store references as attributes (see lib/workspace/editor).
 */
export function deriveContent(doc: Y.Doc): DerivedContent {
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  const lines: string[] = [];
  const linked = new Set<string>();
  const mentioned = new Set<string>();
  const databases = new Set<string>();
  let line = '';

  const flush = () => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) lines.push(t);
    line = '';
  };

  const visit = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment | Y.XmlHook) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert === 'string') line += op.insert;
        const link = op.attributes?.link as { href?: string } | undefined;
        if (link?.href) for (const m of link.href.matchAll(PAGE_HREF)) linked.add(m[1]);
      }
      return;
    }
    if (node instanceof Y.XmlElement) {
      const attrs = node.getAttributes() as Record<string, unknown>;
      const name = node.nodeName;
      if (name === 'mention') {
        const kind = String(attrs.kind ?? '');
        const id = String(attrs.id ?? '');
        if (kind === 'page' && id) linked.add(id);
        if (kind === 'user' && id) mentioned.add(id);
        if (attrs.label) line += `@${String(attrs.label)}`;
      }
      if (name === 'pageLink' && attrs.pageId) linked.add(String(attrs.pageId));
      if (name === 'database' && attrs.databaseId) databases.add(String(attrs.databaseId));
      const isBlock = BLOCK_ELEMENTS.has(name);
      if (isBlock) flush();
      node.toArray().forEach((child) => visit(child as Y.XmlElement | Y.XmlText));
      if (isBlock) flush();
      return;
    }
    if (node instanceof Y.XmlFragment) node.toArray().forEach((child) => visit(child as Y.XmlElement | Y.XmlText));
  };
  visit(fragment);
  flush();

  const plainText = lines.join('\n');
  return {
    plainText,
    plainTextPreview: plainText.slice(0, PREVIEW_CHARS),
    linkedPageIds: [...linked].slice(0, 500),
    mentionedUserIds: [...mentioned].slice(0, 200),
    inlineDatabaseIds: [...databases],
  };
}

/** Rewrite id attributes (e.g. inline database ids) in a snapshot, for duplicates. */
export function remapSnapshot(state: Uint8Array, idMap: Map<string, string>): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const visit = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment) => {
    if (node instanceof Y.XmlElement) {
      const attrs = node.getAttributes() as Record<string, unknown>;
      for (const [key, value] of Object.entries(attrs)) {
        if (typeof value === 'string' && idMap.has(value)) node.setAttribute(key, idMap.get(value)!);
      }
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      node.toArray().forEach((c) => visit(c as Y.XmlElement | Y.XmlText));
    }
  };
  doc.transact(() => visit(doc.getXmlFragment(YDOC_FRAGMENT)));
  return Y.encodeStateAsUpdate(doc);
}
