import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { stateToHtml } from '../../server/google/blocks';
import { blocksToMarkdown, markdownToBlocks, markdownToPage, mdBlocksToYUpdate, parseInline, serializeInline, stateToMdBlocks, ydocToMdBlocks } from '../markdown';
import type { MdBlock } from '../markdown';

const fixture = readFileSync(path.join(__dirname, 'fixtures/roundtrip.md'), 'utf8').trimEnd();

/** Markdown → blocks → Yjs (the stored page format) → blocks → Markdown. */
function roundTrip(md: string): string {
  const blocks = markdownToBlocks(md);
  const state = mdBlocksToYUpdate(blocks);
  return blocksToMarkdown(stateToMdBlocks(state));
}

describe('Markdown round trip', () => {
  it('fixture survives Markdown → blocks → Yjs → blocks → Markdown unchanged', () => {
    expect(roundTrip(fixture)).toBe(fixture);
  });

  it('is stable (a second pass changes nothing)', () => {
    const once = roundTrip(fixture);
    expect(roundTrip(once)).toBe(once);
  });

  it('maps block types', () => {
    const types = markdownToBlocks(fixture).map((b) => b.type);
    expect(types).toEqual(
      expect.arrayContaining(['heading', 'paragraph', 'bulletListItem', 'numberedListItem', 'checkListItem', 'quote', 'codeBlock', 'divider', 'table', 'image', 'toggleListItem', 'callout', 'toc'])
    );
    const code = markdownToBlocks(fixture).find((b) => b.type === 'codeBlock')!;
    expect(code.props).toEqual({ language: 'ts' });
    const table = markdownToBlocks(fixture).find((b) => b.type === 'table')!;
    expect(table.headerRows).toBe(1);
    expect(table.rows).toHaveLength(3);
  });

  it('keeps nesting of lists', () => {
    const blocks = markdownToBlocks('- a\n  - b\n    - c\n- d');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].children?.[0].children?.[0].content).toEqual([{ type: 'text', text: 'c' }]);
  });

  it('writes tableHeader cells and hard breaks into Yjs', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, mdBlocksToYUpdate(markdownToBlocks('| A |\n| --- |\n| b |\n\nx\\\ny')));
    const blocks = ydocToMdBlocks(doc);
    expect(blocks[0].headerRows).toBe(1);
    expect(blocks[1].content).toEqual([{ type: 'text', text: 'x\ny' }]);
  });

  it('renders imported content with the existing HTML exporter', () => {
    const html = stateToHtml(mdBlocksToYUpdate(markdownToBlocks('# Hi\n\n- **a**\n- b')));
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<ul><li><strong>a</strong></li><li>b</li></ul>');
  });
});

describe('inline Markdown', () => {
  it('parses nested emphasis and links', () => {
    expect(parseInline('**a _b_** [c](https://x.y)')).toEqual([
      { type: 'text', text: 'a ', styles: { bold: true } },
      { type: 'text', text: 'b', styles: { bold: true, italic: true } },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'c', href: 'https://x.y' },
    ]);
    expect(parseInline('***both***')).toEqual([{ type: 'text', text: 'both', styles: { bold: true, italic: true } }]);
  });

  it('drops unsafe link targets but keeps the text', () => {
    expect(parseInline('[x](javascript:alert(1))')).toEqual([{ type: 'text', text: 'x' }]);
  });

  it('rewrites links to imported pages as page mentions', () => {
    const runs = parseInline('See [Other](Other%20Page.md).', { resolveLink: (h) => (h === 'Other%20Page.md' ? { kind: 'page', id: 'p1' } : null) });
    expect(runs).toEqual([{ type: 'text', text: 'See ' }, { type: 'mention', kind: 'page', id: 'p1', label: 'Other' }, { type: 'text', text: '.' }]);
    expect(serializeInline(runs, { pageHref: (id) => `/p/${id}` })).toBe('See [Other](/p/p1).');
  });

  it('a paragraph that only links to a page becomes a sub-page block', () => {
    const blocks = markdownToBlocks('[Child](Child.md)', { resolveLink: () => ({ kind: 'page', id: 'c1' }) });
    expect(blocks).toEqual([{ type: 'pageLink', props: { pageId: 'c1' } }]);
  });

  it('escapes Markdown characters in text', () => {
    const runs = [{ type: 'text' as const, text: 'a*b_c [d] `e` <f> | ~g~' }];
    const md = serializeInline(runs);
    expect(parseInline(md)).toEqual(runs);
  });

  it('round-trips adjacent styles without whitespace inside delimiters', () => {
    const runs = [
      { type: 'text' as const, text: 'plain ' },
      { type: 'text' as const, text: 'bold ', styles: { bold: true } },
      { type: 'text' as const, text: 'code', styles: { bold: true, code: true } },
      { type: 'text' as const, text: ' end' },
    ];
    const md = serializeInline(runs);
    expect(md).toBe('plain **bold `code`** end');
    expect(parseInline(md)).toEqual(runs);
  });
});

describe('page import helpers', () => {
  it('takes a leading H1 as the page title', () => {
    const { title, blocks } = markdownToPage('# My page\n\nBody');
    expect(title).toBe('My page');
    expect(blocks).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Body' }] }]);
  });

  it('normalises soft line breaks to spaces (documented)', () => {
    expect(markdownToBlocks('one\ntwo')[0].content).toEqual([{ type: 'text', text: 'one two' }]);
  });

  it('serialises workspace-only blocks lossy but readable', () => {
    const blocks: MdBlock[] = [
      { type: 'pageLink', props: { pageId: 'p9' } },
      { type: 'embed', props: { url: 'https://youtu.be/x' } },
      { type: 'database', props: { databaseId: 'd1' } },
      { type: 'tabs', children: [{ type: 'tabPanel', props: { title: 'One' }, children: [{ type: 'paragraph', content: [{ type: 'text', text: 'Inside' }] }] }] },
      { type: 'paragraph', content: [{ type: 'mention', kind: 'user', id: 'u', label: 'Ada' }] },
    ];
    const md = blocksToMarkdown(blocks, { pageTitle: () => 'Plan', pageHref: (id) => `https://app/p/${id}`, database: () => '[Tasks](Tasks.csv)' });
    expect(md).toBe('[Plan](https://app/p/p9)\n\n[https://youtu.be/x](https://youtu.be/x)\n\n[Tasks](Tasks.csv)\n\n**One**\n\nInside\n\n@Ada');
  });
});
