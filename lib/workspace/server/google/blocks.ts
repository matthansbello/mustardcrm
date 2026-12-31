/**
 * Server-side page content without the editor: build BlockNote content directly as a Yjs
 * XmlFragment (the shape y-prosemirror gives BlockNote 0.58 documents) and render a page's
 * Yjs content as HTML for Drive / Gmail exports.
 *
 * Shape (fragment YDOC_FRAGMENT = 'blocks'):
 *   blockGroup
 *     blockContainer {id}
 *       <blockType {props as attributes}>   paragraph | heading | bulletListItem | image | …
 *         XmlText (formatting marks as attributes: bold: {}, link: {href}) and inline
 *         elements (mention)
 *       blockGroup?                          nested children
 * Tables: table > tableRow > tableCell > tableParagraph > XmlText.
 * Framework-free (yjs only).
 */
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../../shared/config';
import { newId } from '../../shared/ids';

export interface InlineStyles {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
}

export interface InlineRun {
  text: string;
  styles?: InlineStyles;
  /** http(s) / mailto links only. */
  href?: string;
}

export interface ImportedBlock {
  /** BlockNote block type (paragraph, heading, bulletListItem, numberedListItem, checkListItem, quote, codeBlock, image, table, divider, toc, callout, …). */
  type: string;
  props?: Record<string, string | number | boolean>;
  content?: InlineRun[];
  children?: ImportedBlock[];
  /** Tables only: rows → cells → inline content. */
  rows?: InlineRun[][][];
}

export const SAFE_HREF = /^(https?:|mailto:)/i;

const blockId = () => {
  // BlockNote ids are UUID-like; any unique string works.
  const raw = newId(32).toLowerCase();
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
};

function fillText(text: Y.XmlText, runs: InlineRun[]) {
  let at = 0;
  for (const run of runs) {
    if (!run.text) continue;
    // Every mark is given explicitly (null = off): Y.Text otherwise copies the formatting
    // of the preceding character.
    const s = run.styles || {};
    const attrs: Record<string, unknown> = {
      bold: s.bold ? {} : null,
      italic: s.italic ? {} : null,
      underline: s.underline ? {} : null,
      strike: s.strike ? {} : null,
      code: s.code ? {} : null,
      link: run.href && SAFE_HREF.test(run.href) ? { href: run.href } : null,
    };
    text.insert(at, run.text, attrs);
    at += run.text.length;
  }
}

function fillContainer(container: Y.XmlElement, block: ImportedBlock) {
  container.setAttribute('id', blockId());
  const content = new Y.XmlElement(block.type);
  container.insert(0, [content]);
  for (const [k, v] of Object.entries(block.props || {})) content.setAttribute(k, v as string);

  if (block.type === 'table') {
    for (const row of block.rows || []) {
      const tr = new Y.XmlElement('tableRow');
      content.insert(content.length, [tr]);
      for (const cell of row) {
        const td = new Y.XmlElement('tableCell');
        tr.insert(tr.length, [td]);
        const p = new Y.XmlElement('tableParagraph');
        td.insert(0, [p]);
        const text = new Y.XmlText();
        p.insert(0, [text]);
        fillText(text, cell);
      }
    }
  } else if (block.content && block.content.length) {
    const text = new Y.XmlText();
    content.insert(0, [text]);
    fillText(text, block.content);
  }

  if (block.children?.length) {
    const group = new Y.XmlElement('blockGroup');
    container.insert(1, [group]);
    appendContainers(group, block.children);
  }
}

function appendContainers(group: Y.XmlElement, blocks: ImportedBlock[]) {
  for (const block of blocks) {
    const container = new Y.XmlElement('blockContainer');
    group.insert(group.length, [container]);
    fillContainer(container, block);
  }
}

/** Append blocks to a document's content (creating the root blockGroup when empty). */
export function appendBlocks(doc: Y.Doc, blocks: ImportedBlock[]): void {
  doc.transact(() => {
    const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
    let root = fragment.get(0);
    if (!(root instanceof Y.XmlElement) || root.nodeName !== 'blockGroup') {
      root = new Y.XmlElement('blockGroup');
      fragment.insert(fragment.length, [root]);
    }
    appendContainers(root as Y.XmlElement, blocks.length ? blocks : [{ type: 'paragraph' }]);
  });
}

/** A fresh document holding `blocks`, encoded as a Yjs update. */
export function blocksToYUpdate(blocks: ImportedBlock[]): Uint8Array {
  const doc = new Y.Doc();
  appendBlocks(doc, blocks);
  return Y.encodeStateAsUpdate(doc);
}

/** Plain paragraph helper. */
export const para = (text: string, styles?: InlineStyles): ImportedBlock => ({ type: 'paragraph', content: text ? [{ text, styles }] : [] });

// ---------------------------------------------------------------------------
// Yjs → HTML (exports, email)
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface RenderOptions {
  /** Absolute link for a workspace page id (page links and @page mentions). */
  pageUrl?: (pageId: string) => string;
}

function renderInline(el: Y.XmlElement, opts: RenderOptions): string {
  let out = '';
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert !== 'string') continue;
        let html = escapeHtml(op.insert).replace(/\n/g, '<br>');
        const a = op.attributes || {};
        if (a.code) html = `<code>${html}</code>`;
        if (a.bold) html = `<strong>${html}</strong>`;
        if (a.italic) html = `<em>${html}</em>`;
        if (a.underline) html = `<u>${html}</u>`;
        if (a.strike) html = `<s>${html}</s>`;
        const href = (a.link as { href?: string } | undefined)?.href;
        if (href && SAFE_HREF.test(href)) html = `<a href="${escapeHtml(href)}">${html}</a>`;
        out += html;
      }
    } else if (child instanceof Y.XmlElement && child.nodeName === 'mention') {
      const kind = String(child.getAttribute('kind') || '');
      const id = String(child.getAttribute('id') || '');
      const label = String(child.getAttribute('label') || '');
      if (kind === 'page' && id && opts.pageUrl) out += `<a href="${escapeHtml(opts.pageUrl(id))}">${escapeHtml(label || 'Page')}</a>`;
      else if (kind === 'date') out += escapeHtml(id);
      else out += escapeHtml(kind === 'user' ? `@${label || 'someone'}` : label);
    }
  }
  return out;
}

const LIST_TAG: Record<string, 'ul' | 'ol'> = { bulletListItem: 'ul', checkListItem: 'ul', numberedListItem: 'ol' };

function renderGroup(group: Y.XmlElement, opts: RenderOptions): string {
  let out = '';
  let openList: 'ul' | 'ol' | null = null;
  for (const container of group.toArray()) {
    if (!(container instanceof Y.XmlElement) || container.nodeName !== 'blockContainer') continue;
    const parts = container.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
    const content = parts.find((c) => c.nodeName !== 'blockGroup');
    const children = parts.find((c) => c.nodeName === 'blockGroup');
    if (!content) continue;
    const listTag = LIST_TAG[content.nodeName] || null;
    if (openList && openList !== listTag) {
      out += `</${openList}>`;
      openList = null;
    }
    if (listTag && !openList) {
      out += `<${listTag}>`;
      openList = listTag;
    }
    const inner = children ? renderGroup(children, opts) : '';
    out += renderBlock(content, inner, opts);
  }
  if (openList) out += `</${openList}>`;
  return out;
}

function renderBlock(el: Y.XmlElement, childrenHtml: string, opts: RenderOptions): string {
  const attr = (k: string) => String(el.getAttribute(k) ?? '');
  const inline = () => renderInline(el, opts);
  const nested = childrenHtml ? `<div style="margin-left:24px">${childrenHtml}</div>` : '';
  switch (el.nodeName) {
    case 'heading': {
      const level = Math.min(Math.max(Number(el.getAttribute('level')) || 1, 1), 6);
      return `<h${level}>${inline()}</h${level}>${nested}`;
    }
    case 'bulletListItem':
    case 'numberedListItem':
      return `<li>${inline()}${childrenHtml}</li>`;
    case 'checkListItem': {
      // y-prosemirror stores the boolean prop as-is; older docs may hold the string.
      const raw: unknown = el.getAttribute('checked');
      const checked = raw === true || raw === 'true';
      return `<li style="list-style:none">${checked ? '☑' : '☐'} ${inline()}${childrenHtml}</li>`;
    }
    case 'quote':
      return `<blockquote>${inline()}</blockquote>${nested}`;
    case 'codeBlock':
      return `<pre><code>${inline()}</code></pre>${nested}`;
    case 'divider':
      return '<hr>';
    case 'image': {
      const url = attr('url');
      if (!/^https:\/\//.test(url)) return nested;
      const caption = attr('caption');
      return `<figure><img src="${escapeHtml(url)}" alt="${escapeHtml(caption || attr('name'))}" style="max-width:100%">${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>${nested}`;
    }
    case 'file':
    case 'video':
    case 'audio':
    case 'embed': {
      const url = attr('url');
      return /^https:\/\//.test(url) ? `<p><a href="${escapeHtml(url)}">${escapeHtml(attr('name') || url)}</a></p>${nested}` : nested;
    }
    case 'driveEmbed': {
      const url = attr('webViewLink');
      return /^https:\/\//.test(url) ? `<p>📎 <a href="${escapeHtml(url)}">${escapeHtml(attr('name') || 'Google Drive file')}</a></p>${nested}` : nested;
    }
    case 'callout':
      return `<div style="border:1px solid #ccc;border-radius:6px;padding:8px 12px">${escapeHtml(attr('emoji'))} ${inline()}</div>${nested}`;
    case 'pageLink': {
      const id = attr('pageId');
      return id && opts.pageUrl ? `<p>📄 <a href="${escapeHtml(opts.pageUrl(id))}">Linked page</a></p>${nested}` : nested;
    }
    case 'database':
      return `<p><em>(Database: open the page in the workspace to see it.)</em></p>${nested}`;
    case 'toc':
      return nested;
    // Tabs block (Phase 4): every tab's title, then its content.
    case 'tabs':
      return childrenHtml;
    case 'tabPanel':
      return `<h4>${escapeHtml(attr('title') || 'Tab')}</h4>${childrenHtml}`;
    case 'table': {
      const rows = el
        .toArray()
        .filter((r): r is Y.XmlElement => r instanceof Y.XmlElement)
        .map(
          (row) =>
            `<tr>${row
              .toArray()
              .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
              .map((cell) => {
                const tag = cell.nodeName === 'tableHeader' ? 'th' : 'td';
                const text = cell
                  .toArray()
                  .filter((p): p is Y.XmlElement => p instanceof Y.XmlElement)
                  .map((p) => renderInline(p, opts))
                  .join('<br>');
                return `<${tag} style="border:1px solid #ccc;padding:4px 8px">${text}</${tag}>`;
              })
              .join('')}</tr>`
        )
        .join('');
      return `<table style="border-collapse:collapse">${rows}</table>${nested}`;
    }
    default:
      return `<p>${inline()}</p>${nested}`;
  }
}

/** HTML body for a page's Yjs content (no <html> wrapper). */
export function ydocToHtml(doc: Y.Doc, opts: RenderOptions = {}): string {
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  let out = '';
  for (const node of fragment.toArray()) {
    if (node instanceof Y.XmlElement && node.nodeName === 'blockGroup') out += renderGroup(node, opts);
  }
  return out;
}

export function stateToHtml(state: Uint8Array, opts: RenderOptions = {}): string {
  if (!state.byteLength) return '';
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return ydocToHtml(doc, opts);
}

/** Walk imported blocks (depth-first), e.g. to rewrite image URLs. */
export function walkBlocks(blocks: ImportedBlock[], visit: (b: ImportedBlock) => void) {
  for (const b of blocks) {
    visit(b);
    if (b.children) walkBlocks(b.children, visit);
  }
}
