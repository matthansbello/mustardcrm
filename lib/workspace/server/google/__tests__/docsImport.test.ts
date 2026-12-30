import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { deriveContent } from '../../../core/derive';
import { appendBlocks, blocksToYUpdate, stateToHtml, type ImportedBlock } from '../blocks';
import { googleDocToBlocks, type GDocDocument } from '../docsImport';

const p = (text: string, style = 'NORMAL_TEXT', extra: Record<string, unknown> = {}) => ({
  paragraph: { paragraphStyle: { namedStyleType: style }, elements: [{ textRun: { content: `${text}\n`, textStyle: {} } }], ...extra },
});

const doc: GDocDocument = {
  title: 'Q3 plan',
  lists: {
    bul: { listProperties: { nestingLevels: [{ glyphSymbol: '●' }, { glyphSymbol: '○' }] } },
    num: { listProperties: { nestingLevels: [{ glyphType: 'DECIMAL' }] } },
  },
  inlineObjects: { img1: { inlineObjectProperties: { embeddedObject: { description: 'Chart', imageProperties: { contentUri: 'https://lh3.googleusercontent.com/abc' } } } } },
  body: {
    content: [
      { sectionBreak: {} },
      p('Q3 plan', 'TITLE'),
      p('Goals', 'HEADING_1'),
      {
        paragraph: {
          paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
          elements: [
            { textRun: { content: 'Read ', textStyle: {} } },
            { textRun: { content: 'the brief', textStyle: { bold: true, link: { url: 'https://example.com/brief' } } } },
            { textRun: { content: ' and ', textStyle: {} } },
            { textRun: { content: 'reply', textStyle: { italic: true, underline: true } } },
            { textRun: { content: '.\n', textStyle: {} } },
          ],
        },
      },
      p('First', 'NORMAL_TEXT', { bullet: { listId: 'bul', nestingLevel: 0 } }),
      p('Nested', 'NORMAL_TEXT', { bullet: { listId: 'bul', nestingLevel: 1 } }),
      p('Second', 'NORMAL_TEXT', { bullet: { listId: 'bul', nestingLevel: 0 } }),
      p('Step one', 'NORMAL_TEXT', { bullet: { listId: 'num', nestingLevel: 0 } }),
      { paragraph: { elements: [{ inlineObjectElement: { inlineObjectId: 'img1' } }, { textRun: { content: '\n' } }] } },
      { paragraph: { elements: [{ horizontalRule: {} }, { textRun: { content: '\n' } }] } },
      {
        table: {
          tableRows: [
            { tableCells: [{ content: [p('Owner')] }, { content: [p('Due')] }] },
            { tableCells: [{ content: [p('Ada'), p('Lagos')] }, { content: [p('Friday')] }] },
          ],
        },
      },
      { paragraph: { elements: [{ textRun: { content: 'const x = 1;\n', textStyle: { weightedFontFamily: { fontFamily: 'Courier New' } } } }] } },
      { paragraph: { elements: [{ textRun: { content: 'internal', textStyle: { link: { headingId: 'h.1' } } } }, { textRun: { content: ' js', textStyle: { link: { url: 'javascript:alert(1)' } } } }, { textRun: { content: '\n' } }] } },
      p(''),
      p(''),
    ],
  },
};

describe('googleDocToBlocks', () => {
  const { title, blocks, imageCount } = googleDocToBlocks(doc);

  it('uses the doc title and drops a repeated TITLE paragraph', () => {
    expect(title).toBe('Q3 plan');
    expect(blocks[0]).toMatchObject({ type: 'heading', props: { level: 1 }, content: [{ text: 'Goals' }] });
  });

  it('keeps bold/italic/underline and safe links', () => {
    expect(blocks[1].content).toEqual([
      { text: 'Read ' },
      { text: 'the brief', href: 'https://example.com/brief', styles: { bold: true } },
      { text: ' and ' },
      { text: 'reply', styles: { italic: true, underline: true } },
      { text: '.' },
    ]);
  });

  it('nests list items by level and tells bullets from numbers', () => {
    expect(blocks[2]).toMatchObject({ type: 'bulletListItem', content: [{ text: 'First' }], children: [{ type: 'bulletListItem', content: [{ text: 'Nested' }] }] });
    expect(blocks[3]).toMatchObject({ type: 'bulletListItem', content: [{ text: 'Second' }] });
    expect(blocks[4]).toMatchObject({ type: 'numberedListItem', content: [{ text: 'Step one' }] });
  });

  it('converts images, rules, tables and code', () => {
    expect(blocks[5]).toEqual({ type: 'image', props: { url: 'https://lh3.googleusercontent.com/abc', caption: 'Chart' } });
    expect(imageCount).toBe(1);
    expect(blocks[6]).toEqual({ type: 'divider' });
    expect(blocks[7].type).toBe('table');
    expect(blocks[7].rows![1][0].map((r) => r.text).join('')).toBe('Ada\nLagos');
    expect(blocks[8]).toEqual({ type: 'codeBlock', content: [{ text: 'const x = 1;' }] });
  });

  it('drops unsafe and doc-internal links and trailing empty paragraphs', () => {
    expect(blocks[9].content).toEqual([{ text: 'internal js' }]);
    expect(blocks).toHaveLength(10);
  });
});

describe('blocks → Yjs (BlockNote shape) → HTML', () => {
  const blocks: ImportedBlock[] = [
    { type: 'heading', props: { level: 2 }, content: [{ text: 'Hello' }] },
    { type: 'paragraph', content: [{ text: 'bold', styles: { bold: true } }, { text: ' plain' }, { text: ' link', href: 'https://x.y' }] },
    { type: 'bulletListItem', content: [{ text: 'a' }], children: [{ type: 'bulletListItem', content: [{ text: 'a1' }] }] },
    { type: 'table', rows: [[[{ text: '<b>' }], [{ text: 'c2' }]]] },
    { type: 'checkListItem', props: { checked: true }, content: [{ text: 'done' }] },
  ];

  it('builds blockGroup > blockContainer > block with props as attributes', () => {
    const d = new Y.Doc();
    Y.applyUpdate(d, blocksToYUpdate(blocks));
    const frag = d.getXmlFragment('blocks');
    expect(frag.length).toBe(1);
    const group = frag.get(0) as Y.XmlElement;
    expect(group.nodeName).toBe('blockGroup');
    const first = group.get(0) as Y.XmlElement;
    expect(first.nodeName).toBe('blockContainer');
    expect(first.getAttribute('id')).toMatch(/^[a-z0-9]{8}-/);
    const heading = first.get(0) as Y.XmlElement;
    expect(heading.nodeName).toBe('heading');
    expect(heading.getAttribute('level') as unknown).toBe(2);
    // Marks don't leak onto following text.
    const para = (group.get(1) as Y.XmlElement).get(0) as Y.XmlElement;
    const delta = (para.get(0) as Y.XmlText).toDelta();
    expect(delta).toEqual([
      { insert: 'bold', attributes: { bold: {} } },
      { insert: ' plain' },
      { insert: ' link', attributes: { link: { href: 'https://x.y' } } },
    ]);
    // Children live in a nested blockGroup.
    const list = group.get(2) as Y.XmlElement;
    expect((list.get(1) as Y.XmlElement).nodeName).toBe('blockGroup');
    // Table cells: tableRow > tableCell > tableParagraph.
    const table = (group.get(3) as Y.XmlElement).get(0) as Y.XmlElement;
    expect(((table.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0)).toBeInstanceOf(Y.XmlElement);
    expect(deriveContent(d).plainText).toContain('Hello');
  });

  it('appends to an existing document', () => {
    const d = new Y.Doc();
    appendBlocks(d, [{ type: 'paragraph', content: [{ text: 'one' }] }]);
    appendBlocks(d, [{ type: 'paragraph', content: [{ text: 'two' }] }]);
    expect((d.getXmlFragment('blocks').get(0) as Y.XmlElement).length).toBe(2);
  });

  it('renders escaped HTML with lists, tables and links', () => {
    const html = stateToHtml(blocksToYUpdate(blocks));
    expect(html).toContain('<h2>Hello</h2>');
    expect(html).toContain('<strong>bold</strong> plain<a href="https://x.y"> link</a>');
    expect(html).toContain('<ul><li>a<ul><li>a1</li></ul></li></ul>');
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('☑ done');
  });
});
