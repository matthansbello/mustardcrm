/**
 * Clean a page's Yjs state before serving it on a page published to the web. The public
 * renderer hides these things too, but the raw bytes are downloadable, so the server removes:
 *   - titles of pages that aren't part of the published tree (page-mention labels),
 *   - people's uids and names in user mentions (they become "someone" unless names are kept),
 *   - ids of embedded databases (the database itself is never served).
 * Framework-free (yjs only).
 */
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../shared/config';

export interface PublicDocOptions {
  /** Pages whose titles may appear (the published page, its path and visible sub-pages). */
  publicPageIds: Set<string>;
  /** Keep teammates' display names in @mentions (uids are always removed). Default true. */
  keepPeopleNames?: boolean;
}

function walk(node: Y.XmlElement | Y.XmlFragment, visit: (el: Y.XmlElement) => void) {
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement) {
      visit(child);
      walk(child, visit);
    }
  }
}

export function sanitizePublicState(state: Uint8Array, opts: PublicDocOptions): Uint8Array {
  if (!state.byteLength) return state;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const keepNames = opts.keepPeopleNames !== false;
  doc.transact(() => {
    walk(doc.getXmlFragment(YDOC_FRAGMENT), (el) => {
      if (el.nodeName === 'mention') {
        const kind = el.getAttribute('kind');
        if (kind === 'user') {
          el.setAttribute('id', '');
          if (!keepNames) el.setAttribute('label', 'someone');
        } else if (kind === 'page') {
          const id = String(el.getAttribute('id') || '');
          if (!opts.publicPageIds.has(id)) {
            el.setAttribute('id', '');
            el.setAttribute('label', 'Page');
          }
        }
      } else if (el.nodeName === 'database') {
        el.setAttribute('databaseId', '');
      } else if (el.nodeName === 'pageLink') {
        const id = String(el.getAttribute('pageId') || '');
        if (!opts.publicPageIds.has(id)) el.setAttribute('pageId', '');
      }
    });
  });
  return Y.encodeStateAsUpdate(doc);
}
