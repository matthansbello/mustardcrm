/**
 * MdBlock[] ⇄ the page's Yjs document, in BlockNote 0.58's y-prosemirror shape (see
 * server/google/blocks.ts for the layout):
 *
 *   XmlFragment('blocks') > blockGroup > blockContainer{id} > <type {props}> > XmlText | mention | hardBreak
 *                                                          > blockGroup (children)
 *   table > tableRow > tableCell | tableHeader > tableParagraph > XmlText
 *
 * Framework-free (yjs only), so imports run in route handlers and exports in Cloud Functions.
 */
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../config';
import { newId } from '../ids';
import { normalizeRuns } from './inline';
import type { MdBlock, MdInline, MdStyles } from './types';

const blockId = () => {
  const raw = newId(32).toLowerCase();
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
};

const MARKS: (keyof MdStyles)[] = ['bold', 'italic', 'underline', 'strike', 'code'];

/** Fill an element with inline content: text runs (marks as attributes), mentions, hard breaks. */
function fillInline(el: Y.XmlElement, runs: MdInline[]) {
  let text: Y.XmlText | null = null;
  const nodes: (Y.XmlText | Y.XmlElement)[] = [];
  const pending: { text: Y.XmlText; ops: { insert: string; attrs: Record<string, unknown> }[] }[] = [];
  for (const run of runs) {
    if (run.type === 'mention') {
      text = null;
      const m = new Y.XmlElement('mention');
      m.setAttribute('kind', run.kind);
      m.setAttribute('id', run.id);
      m.setAttribute('label', run.label);
      nodes.push(m);
      continue;
    }
    const parts = run.text.split('\n');
    parts.forEach((part, k) => {
      if (k > 0) {
        text = null;
        nodes.push(new Y.XmlElement('hardBreak'));
      }
      if (!part) return;
      if (!text) {
        text = new Y.XmlText();
        nodes.push(text);
        pending.push({ text, ops: [] });
      }
      const s = run.styles || {};
      // Every mark is explicit (null = off): Y.Text otherwise copies the previous formatting.
      const attrs: Record<string, unknown> = {};
      for (const mk of MARKS) attrs[mk] = s[mk] ? {} : null;
      attrs.link = run.href ? { href: run.href } : null;
      pending[pending.length - 1].ops.push({ insert: part, attrs });
    });
  }
  if (!nodes.length) return;
  el.insert(el.length, nodes);
  // Text can only be inserted once the XmlText is integrated into the document.
  for (const p of pending) {
    let pos = 0;
    for (const op of p.ops) {
      p.text.insert(pos, op.insert, op.attrs);
      pos += op.insert.length;
    }
  }
}

function fillContainer(container: Y.XmlElement, block: MdBlock) {
  container.setAttribute('id', blockId());
  const content = new Y.XmlElement(block.type);
  for (const [k, v] of Object.entries(block.props || {})) content.setAttribute(k, v as string);
  container.insert(0, [content]);

  if (block.type === 'table') {
    const header = block.headerRows || 0;
    (block.rows || []).forEach((row, r) => {
      const tr = new Y.XmlElement('tableRow');
      content.insert(content.length, [tr]);
      for (const cell of row) {
        const td = new Y.XmlElement(r < header ? 'tableHeader' : 'tableCell');
        tr.insert(tr.length, [td]);
        const para = new Y.XmlElement('tableParagraph');
        td.insert(0, [para]);
        fillInline(para, cell);
      }
    });
  } else if (block.content?.length) {
    fillInline(content, block.content);
  }

  if (block.children?.length) {
    const group = new Y.XmlElement('blockGroup');
    container.insert(1, [group]);
    appendContainers(group, block.children);
  }
}

function appendContainers(group: Y.XmlElement, blocks: MdBlock[]) {
  for (const block of blocks) {
    const container = new Y.XmlElement('blockContainer');
    group.insert(group.length, [container]);
    fillContainer(container, block);
  }
}

/** Append blocks to a document (creating the root blockGroup when it's empty). */
export function appendMdBlocks(doc: Y.Doc, blocks: MdBlock[]): void {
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

/** A fresh document holding `blocks`, encoded as a Yjs update (for mergeIntoSnapshot). */
export function mdBlocksToYUpdate(blocks: MdBlock[]): Uint8Array {
  const doc = new Y.Doc();
  appendMdBlocks(doc, blocks);
  return Y.encodeStateAsUpdate(doc);
}

// ---------------------------------------------------------------------------
// Yjs → blocks
// ---------------------------------------------------------------------------

function readInline(el: Y.XmlElement): MdInline[] {
  const out: MdInline[] = [];
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof op.insert !== 'string') continue;
        const a = op.attributes || {};
        const styles: MdStyles = {};
        for (const mk of MARKS) if (a[mk]) styles[mk] = true;
        const run: MdInline = { type: 'text', text: op.insert };
        if (Object.keys(styles).length) run.styles = styles;
        const href = (a.link as { href?: string } | undefined)?.href;
        if (href) run.href = href;
        out.push(run);
      }
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === 'mention') {
        const kind = String(child.getAttribute('kind') || 'user');
        out.push({
          type: 'mention',
          kind: kind === 'page' || kind === 'date' ? kind : 'user',
          id: String(child.getAttribute('id') || ''),
          label: String(child.getAttribute('label') || ''),
        });
      } else if (child.nodeName === 'hardBreak') {
        out.push({ type: 'text', text: '\n' });
      }
    }
  }
  return normalizeRuns(out);
}

function readBlock(container: Y.XmlElement): MdBlock | null {
  const parts = container.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
  const content = parts.find((c) => c.nodeName !== 'blockGroup');
  const group = parts.find((c) => c.nodeName === 'blockGroup');
  if (!content) return null;
  const block: MdBlock = { type: content.nodeName };
  const attrs = content.getAttributes() as Record<string, unknown>;
  const props: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') props[k] = v;
  }
  if (Object.keys(props).length) block.props = props;
  if (content.nodeName === 'table') {
    const rows = content.toArray().filter((r): r is Y.XmlElement => r instanceof Y.XmlElement);
    let headerRows = 0;
    let counting = true;
    block.rows = rows.map((row) => {
      const cells = row.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      if (counting && cells.length && cells.every((c) => c.nodeName === 'tableHeader')) headerRows++;
      else counting = false;
      return cells.map((cell) => {
        const paras = cell.toArray().filter((p): p is Y.XmlElement => p instanceof Y.XmlElement);
        const runs: MdInline[] = [];
        paras.forEach((p, k) => {
          if (k > 0) runs.push({ type: 'text', text: '\n' });
          runs.push(...readInline(p));
        });
        return runs;
      });
    });
    if (headerRows) block.headerRows = headerRows;
  } else {
    const inline = readInline(content);
    if (inline.length) block.content = inline;
  }
  if (group) {
    const children = readGroup(group);
    if (children.length) block.children = children;
  }
  return block;
}

function readGroup(group: Y.XmlElement): MdBlock[] {
  const out: MdBlock[] = [];
  for (const node of group.toArray()) {
    if (node instanceof Y.XmlElement && node.nodeName === 'blockContainer') {
      const b = readBlock(node);
      if (b) out.push(b);
    }
  }
  return out;
}

/** The page's blocks, read from its Yjs document. */
export function ydocToMdBlocks(doc: Y.Doc): MdBlock[] {
  const out: MdBlock[] = [];
  for (const node of doc.getXmlFragment(YDOC_FRAGMENT).toArray()) {
    if (node instanceof Y.XmlElement && node.nodeName === 'blockGroup') out.push(...readGroup(node));
  }
  return out;
}

/** Same, from an encoded state. */
export function stateToMdBlocks(state: Uint8Array): MdBlock[] {
  if (!state.byteLength) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return ydocToMdBlocks(doc);
}
