import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { BlockNoteEditor, BlockNoteSchema, createBlockSpec, defaultBlockSpecs, type PartialBlock } from '@blocknote/core';
import { blocksToYDoc, yDocToBlocks } from '@blocknote/core/yjs';
import { YDOC_FRAGMENT } from '../../config';
import { blocksToYDocState, blocksToYUpdate, type ResolvedBlock } from '../ydoc';

// Headless mirror of the workspace schema (components/workspace/editor/schema.tsx): same block
// types and prop schemas, without the React renderers.
const noRender = { render: () => ({ dom: undefined as unknown as HTMLElement }) };
const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    callout: createBlockSpec(
      { type: 'callout', propSchema: { emoji: { default: '💡' }, tone: { default: 'default', values: ['default', 'blue', 'green', 'yellow', 'red', 'purple'] } }, content: 'inline' },
      noRender
    )(),
    pageLink: createBlockSpec({ type: 'pageLink', propSchema: { pageId: { default: '' } }, content: 'none' }, noRender)(),
    embed: createBlockSpec({ type: 'embed', propSchema: { url: { default: '' } }, content: 'none' }, noRender)(),
    toc: createBlockSpec({ type: 'toc', propSchema: {}, content: 'none' }, noRender)(),
    database: createBlockSpec({ type: 'database', propSchema: { databaseId: { default: '' } }, content: 'none' }, noRender)(),
  },
});
const editor = BlockNoteEditor.create({ schema });

const SAMPLE: ResolvedBlock[] = [
  { type: 'heading', level: 2, text: 'Agenda' },
  { type: 'paragraph', text: [{ text: 'Bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' and ' }, { text: 'code', code: true }] },
  { type: 'paragraph', text: [{ text: 'A link', href: 'https://mustardhq.com' }] },
  { type: 'paragraph' },
  { type: 'bullet', text: 'One', children: [{ type: 'bullet', text: 'Nested' }] },
  { type: 'numbered', text: 'First' },
  { type: 'check', text: 'Done thing', checked: true },
  { type: 'check', text: 'Open thing' },
  { type: 'toggle', text: 'More', children: [{ type: 'paragraph', text: 'Hidden detail' }] },
  { type: 'callout', text: 'Heads up', emoji: '📌', tone: 'yellow' },
  { type: 'quote', text: 'Quoted' },
  { type: 'divider' },
  { type: 'toc' },
  { type: 'database', databaseId: 'db123' },
  { type: 'pageLink', pageId: 'page456' },
];

/** The same document written by BlockNote itself. */
const EXPECTED: PartialBlock<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>[] = [
  { type: 'heading', props: { level: 2 }, content: 'Agenda' },
  {
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Bold', styles: { bold: true } },
      { type: 'text', text: ' and ', styles: {} },
      { type: 'text', text: 'italic', styles: { italic: true } },
      { type: 'text', text: ' and ', styles: {} },
      { type: 'text', text: 'code', styles: { code: true } },
    ],
  },
  { type: 'paragraph', content: [{ type: 'link', href: 'https://mustardhq.com', content: 'A link' }] },
  { type: 'paragraph' },
  { type: 'bulletListItem', content: 'One', children: [{ type: 'bulletListItem', content: 'Nested' }] },
  { type: 'numberedListItem', content: 'First' },
  { type: 'checkListItem', props: { checked: true }, content: 'Done thing' },
  { type: 'checkListItem', content: 'Open thing' },
  { type: 'toggleListItem', content: 'More', children: [{ type: 'paragraph', content: 'Hidden detail' }] },
  { type: 'callout', props: { emoji: '📌', tone: 'yellow' }, content: 'Heads up' },
  { type: 'quote', content: 'Quoted' },
  { type: 'divider' },
  { type: 'toc' },
  { type: 'database', props: { databaseId: 'db123' } },
  { type: 'pageLink', props: { pageId: 'page456' } },
];

/** Blocks without ids, for comparison. */
function stripIds(blocks: unknown): unknown {
  if (Array.isArray(blocks)) return blocks.map(stripIds);
  if (blocks && typeof blocks === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(blocks)) if (k !== 'id') out[k] = stripIds(v);
    return out;
  }
  return blocks;
}

/** Y.Xml tree as plain data (ids dropped). */
function xmlTree(node: Y.XmlFragment | Y.XmlElement | Y.XmlText): unknown {
  if (node instanceof Y.XmlText) return { text: node.toDelta() };
  const children = node.toArray().map((c) => xmlTree(c as Y.XmlElement | Y.XmlText));
  if (node instanceof Y.XmlElement) {
    const { id: _id, ...attrs } = node.getAttributes() as Record<string, unknown>;
    void _id;
    return { name: node.nodeName, attrs, children };
  }
  return { children };
}

describe('template blocks → Yjs', () => {
  it('round-trips through yDocToBlocks', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, blocksToYUpdate(SAMPLE));
    const ours = yDocToBlocks(editor, doc, YDOC_FRAGMENT);
    const theirs = yDocToBlocks(editor, blocksToYDoc(editor, EXPECTED, YDOC_FRAGMENT), YDOC_FRAGMENT);
    expect(stripIds(ours)).toEqual(stripIds(theirs));
    expect(ours.map((b) => b.type)).toEqual(EXPECTED.map((b) => b.type));
  });

  it('writes the same Yjs tree as BlockNote', () => {
    const ours = xmlTree(blocksToYDocState(SAMPLE).getXmlFragment(YDOC_FRAGMENT));
    const theirs = xmlTree(blocksToYDoc(editor, EXPECTED, YDOC_FRAGMENT).getXmlFragment(YDOC_FRAGMENT));
    expect(ours).toEqual(theirs);
  });

  it('gives every block a unique id', () => {
    const doc = blocksToYDocState(SAMPLE);
    const ids = yDocToBlocks(editor, doc, YDOC_FRAGMENT).map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('produces an empty document for no blocks', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, blocksToYUpdate([]));
    expect(doc.getXmlFragment(YDOC_FRAGMENT).length).toBe(0);
  });
});
