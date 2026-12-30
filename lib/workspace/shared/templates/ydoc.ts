/**
 * Build page content for templates as a Yjs document in BlockNote 0.58's y-prosemirror format,
 * without a BlockNote editor (so it runs in route handlers without the React schema):
 *
 *   XmlFragment('blocks') > blockGroup > blockContainer{id} > <blockType attrs> > XmlText
 *                                                          > blockGroup (children)
 *
 * Attributes mirror what `blocksToYDoc` writes for the workspace schema
 * (components/workspace/editor/schema.tsx); the round trip through `yDocToBlocks` is covered
 * by __tests__/ydoc.test.ts.
 */
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../config';
import { newId } from '../ids';
import type { TplBlock, TplText } from './types';

/** A template block whose local keys (database / page) have been resolved to real ids. */
export type ResolvedBlock =
  | Exclude<TplBlock, { type: 'database' | 'pageLink' | 'bullet' | 'numbered' | 'toggle' }>
  | { type: 'bullet' | 'numbered' | 'toggle'; text: TplText; children?: ResolvedBlock[] }
  | { type: 'database'; databaseId: string }
  | { type: 'pageLink'; pageId: string };

const TEXT_DEFAULTS = { backgroundColor: 'default', textColor: 'default', textAlignment: 'left' } as const;

function textNode(text: TplText | undefined): Y.XmlText | null {
  if (text === undefined || text === '' || (Array.isArray(text) && text.length === 0)) return null;
  const node = new Y.XmlText();
  const runs = typeof text === 'string' ? [{ text }] : text;
  const delta = runs
    .filter((r) => r.text)
    .map((r) => {
      const attributes: Record<string, object> = {};
      if ('bold' in r && r.bold) attributes.bold = {};
      if ('italic' in r && r.italic) attributes.italic = {};
      if ('code' in r && r.code) attributes.code = {};
      if ('href' in r && r.href) attributes.link = { href: r.href };
      return Object.keys(attributes).length ? { insert: r.text, attributes } : { insert: r.text };
    });
  node.applyDelta(delta);
  return node;
}

function element(name: string, attrs: Record<string, string | number | boolean>, text?: TplText): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  const t = textNode(text);
  if (t) el.insert(0, [t]);
  return el;
}

function contentElement(block: ResolvedBlock): Y.XmlElement {
  switch (block.type) {
    case 'heading':
      return element('heading', { ...TEXT_DEFAULTS, level: block.level, isToggleable: false }, block.text);
    case 'paragraph':
      return element('paragraph', { ...TEXT_DEFAULTS }, block.text);
    case 'bullet':
      return element('bulletListItem', { ...TEXT_DEFAULTS }, block.text);
    case 'numbered':
      return element('numberedListItem', { ...TEXT_DEFAULTS }, block.text);
    case 'check':
      return element('checkListItem', { ...TEXT_DEFAULTS, checked: !!block.checked }, block.text);
    case 'toggle':
      return element('toggleListItem', { ...TEXT_DEFAULTS }, block.text);
    case 'callout':
      return element('callout', { emoji: block.emoji || '💡', tone: block.tone || 'default' }, block.text);
    case 'quote':
      return element('quote', { backgroundColor: 'default', textColor: 'default' }, block.text);
    case 'divider':
      return element('divider', {});
    case 'toc':
      return element('toc', {});
    case 'database':
      return element('database', { databaseId: block.databaseId });
    case 'pageLink':
      return element('pageLink', { pageId: block.pageId });
  }
}

function blockGroup(blocks: ResolvedBlock[]): Y.XmlElement {
  const group = new Y.XmlElement('blockGroup');
  group.insert(
    0,
    blocks.map((block) => {
      const container = new Y.XmlElement('blockContainer');
      container.setAttribute('id', newId());
      const parts: Y.XmlElement[] = [contentElement(block)];
      const children = 'children' in block ? block.children : undefined;
      if (children?.length) parts.push(blockGroup(children));
      container.insert(0, parts);
      return container;
    })
  );
  return group;
}

/** A fresh Y.Doc holding `blocks` in the page fragment. */
export function blocksToYDocState(blocks: ResolvedBlock[]): Y.Doc {
  const doc = new Y.Doc();
  if (blocks.length) {
    doc.transact(() => {
      doc.getXmlFragment(YDOC_FRAGMENT).insert(0, [blockGroup(blocks)]);
    });
  }
  return doc;
}

/** Encoded Yjs update for `blocks`, ready for `mergeIntoSnapshot`. */
export function blocksToYUpdate(blocks: ResolvedBlock[]): Uint8Array {
  return Y.encodeStateAsUpdate(blocksToYDocState(blocks));
}

/** Plain text of template blocks (for `plainTextPreview` before the first edit). */
export function blocksPlainText(blocks: (ResolvedBlock | TplBlock)[]): string {
  const lines: string[] = [];
  const textOf = (t: TplText | undefined) => (t === undefined ? '' : typeof t === 'string' ? t : t.map((r) => r.text).join(''));
  const walk = (list: (ResolvedBlock | TplBlock)[]) => {
    for (const b of list) {
      if ('text' in b) {
        const s = textOf(b.text).trim();
        if (s) lines.push(s);
      }
      if ('children' in b && b.children) walk(b.children);
    }
  };
  walk(blocks);
  return lines.join('\n');
}
