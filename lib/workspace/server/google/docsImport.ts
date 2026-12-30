/**
 * Google Docs API document (documents.get JSON) → workspace blocks (notionprd.md §8.3
 * "Import a Google Doc as a page, converting headings, lists, tables, images and links").
 * Pure: image blocks carry Google's short-lived `contentUri`; the import route copies those
 * into Storage and rewrites the URLs.
 */
import { SAFE_HREF, type ImportedBlock, type InlineRun } from './blocks';

// --- The subset of the Docs API schema we read ----------------------------------------------

export interface GDocTextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  link?: { url?: string; headingId?: string; bookmarkId?: string };
  weightedFontFamily?: { fontFamily?: string };
}

export interface GDocParagraphElement {
  textRun?: { content?: string; textStyle?: GDocTextStyle };
  inlineObjectElement?: { inlineObjectId?: string };
  horizontalRule?: Record<string, unknown>;
  pageBreak?: Record<string, unknown>;
  person?: { personProperties?: { name?: string; email?: string } };
  richLink?: { richLinkProperties?: { title?: string; uri?: string } };
  dateElement?: { dateElementProperties?: { displayText?: string } };
}

export interface GDocParagraph {
  elements?: GDocParagraphElement[];
  paragraphStyle?: { namedStyleType?: string };
  bullet?: { listId?: string; nestingLevel?: number };
}

export interface GDocStructuralElement {
  paragraph?: GDocParagraph;
  table?: { tableRows?: { tableCells?: { content?: GDocStructuralElement[] }[] }[] };
  tableOfContents?: { content?: GDocStructuralElement[] };
  sectionBreak?: Record<string, unknown>;
}

export interface GDocDocument {
  documentId?: string;
  title?: string;
  body?: { content?: GDocStructuralElement[] };
  lists?: Record<string, { listProperties?: { nestingLevels?: { glyphType?: string; glyphSymbol?: string }[] } }>;
  inlineObjects?: Record<
    string,
    { inlineObjectProperties?: { embeddedObject?: { title?: string; description?: string; imageProperties?: { contentUri?: string } } } }
  >;
}

export interface ConvertedDoc {
  title: string;
  blocks: ImportedBlock[];
  /** Number of images whose content must be copied (their URLs are Google's contentUri). */
  imageCount: number;
}

const HEADING: Record<string, number> = { TITLE: 1, HEADING_1: 1, SUBTITLE: 2, HEADING_2: 2, HEADING_3: 3, HEADING_4: 4, HEADING_5: 5, HEADING_6: 6 };
const MONO = /mono|courier|consolas|menlo/i;

function runsOf(p: GDocParagraph): { runs: InlineRun[]; images: { url: string; caption: string }[]; rule: boolean } {
  const runs: InlineRun[] = [];
  const images: { url: string; caption: string }[] = [];
  let rule = false;
  for (const el of p.elements || []) {
    if (el.textRun?.content) {
      const st = el.textRun.textStyle || {};
      // \u000b is a soft line break inside a paragraph; the trailing \n ends the paragraph.
      const text = el.textRun.content.replace(/\u000b/g, '\n');
      const url = st.link?.url && SAFE_HREF.test(st.link.url) ? st.link.url : undefined;
      runs.push({
        text,
        href: url,
        styles: {
          bold: st.bold || undefined,
          italic: st.italic || undefined,
          underline: (st.underline && !url) || undefined,
          strike: st.strikethrough || undefined,
          code: (st.weightedFontFamily?.fontFamily && MONO.test(st.weightedFontFamily.fontFamily)) || undefined,
        },
      });
    } else if (el.inlineObjectElement?.inlineObjectId) {
      images.push({ url: el.inlineObjectElement.inlineObjectId, caption: '' });
    } else if (el.horizontalRule) {
      rule = true;
    } else if (el.person?.personProperties) {
      const pp = el.person.personProperties;
      runs.push({ text: pp.name || pp.email || '', href: pp.email ? `mailto:${pp.email}` : undefined });
    } else if (el.richLink?.richLinkProperties) {
      const rl = el.richLink.richLinkProperties;
      runs.push({ text: rl.title || rl.uri || '', href: rl.uri && SAFE_HREF.test(rl.uri) ? rl.uri : undefined });
    } else if (el.dateElement?.dateElementProperties?.displayText) {
      runs.push({ text: el.dateElement.dateElementProperties.displayText });
    }
  }
  return { runs: trimRuns(mergeRuns(runs)), images, rule };
}

/** Join neighbouring runs with identical formatting. */
function mergeRuns(runs: InlineRun[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.href === r.href && JSON.stringify(prev.styles || {}) === JSON.stringify(r.styles || {})) prev.text += r.text;
    else out.push({ ...r, styles: r.styles && Object.values(r.styles).some(Boolean) ? r.styles : undefined });
  }
  return out;
}

/** Drop the paragraph's trailing newline. */
function trimRuns(runs: InlineRun[]): InlineRun[] {
  if (!runs.length) return runs;
  const last = runs[runs.length - 1];
  last.text = last.text.replace(/\n+$/, '');
  return runs.filter((r) => r.text.length > 0);
}

function plainText(runs: InlineRun[]): string {
  return runs.map((r) => r.text).join('');
}

function isOrdered(doc: GDocDocument, listId: string | undefined, level: number): boolean {
  const glyph = listId ? doc.lists?.[listId]?.listProperties?.nestingLevels?.[level]?.glyphType : undefined;
  return !!glyph && glyph !== 'GLYPH_TYPE_UNSPECIFIED' && glyph !== 'NONE';
}

interface ImageRef {
  block: ImportedBlock;
  objectId: string;
}

function convertElements(doc: GDocDocument, elements: GDocStructuralElement[], images: ImageRef[]): ImportedBlock[] {
  const out: ImportedBlock[] = [];
  // Open list items by nesting level, so deeper items become children of shallower ones.
  let listStack: ImportedBlock[] = [];

  for (const el of elements) {
    if (el.paragraph) {
      const p = el.paragraph;
      const { runs, images: imgs, rule } = runsOf(p);
      const imageBlocks = imgs.map((i) => {
        const obj = doc.inlineObjects?.[i.url]?.inlineObjectProperties?.embeddedObject;
        const block: ImportedBlock = { type: 'image', props: { url: obj?.imageProperties?.contentUri || '', caption: obj?.description || obj?.title || '' } };
        images.push({ block, objectId: i.url });
        return block;
      });

      if (p.bullet) {
        const level = Math.max(0, Math.min(p.bullet.nestingLevel || 0, 8));
        const item: ImportedBlock = { type: isOrdered(doc, p.bullet.listId, level) ? 'numberedListItem' : 'bulletListItem', content: runs };
        listStack = listStack.slice(0, level);
        const parent = listStack[level - 1];
        if (level > 0 && parent) parent.children = [...(parent.children || []), item];
        else out.push(item);
        listStack[level] = item;
        if (imageBlocks.length) item.children = [...(item.children || []), ...imageBlocks];
        continue;
      }
      listStack = [];

      const style = p.paragraphStyle?.namedStyleType || 'NORMAL_TEXT';
      if (rule && !plainText(runs).trim()) {
        out.push({ type: 'divider' });
      } else if (HEADING[style] && plainText(runs).trim()) {
        out.push({ type: 'heading', props: { level: HEADING[style] }, content: runs });
      } else if (runs.length && runs.every((r) => r.styles?.code) && !runs.some((r) => r.href)) {
        // A paragraph set entirely in a monospace font: code. Consecutive ones join up.
        const prev = out[out.length - 1];
        const text = plainText(runs);
        if (prev?.type === 'codeBlock') prev.content = [{ text: `${plainText(prev.content || [])}\n${text}` }];
        else out.push({ type: 'codeBlock', content: [{ text }] });
      } else if (runs.length || !imageBlocks.length) {
        out.push({ type: 'paragraph', content: runs });
      }
      out.push(...imageBlocks);
      continue;
    }
    listStack = [];
    if (el.table) {
      const rows = (el.table.tableRows || []).map((row) =>
        (row.tableCells || []).map((cell) => {
          // A cell can hold several paragraphs; the editor's cells hold one, so join them.
          const parts = (cell.content || []).filter((c) => c.paragraph).map((c) => runsOf(c.paragraph!).runs);
          const joined: InlineRun[] = [];
          parts.forEach((runs, i) => {
            if (i > 0 && runs.length) joined.push({ text: '\n' });
            joined.push(...runs);
          });
          return mergeRuns(joined);
        })
      );
      if (rows.length) out.push({ type: 'table', rows });
    } else if (el.tableOfContents) {
      out.push({ type: 'toc' });
    }
  }
  return out;
}

/** Drop empty paragraphs at the start and end, and collapse runs of 3+ empty paragraphs. */
function tidy(blocks: ImportedBlock[]): ImportedBlock[] {
  const isEmpty = (b: ImportedBlock) => b.type === 'paragraph' && !(b.content || []).some((r) => r.text.trim());
  const out: ImportedBlock[] = [];
  let empties = 0;
  for (const b of blocks) {
    if (isEmpty(b)) {
      empties++;
      if (empties > 1) continue;
    } else empties = 0;
    out.push(b);
  }
  while (out.length && isEmpty(out[0])) out.shift();
  while (out.length && isEmpty(out[out.length - 1])) out.pop();
  return out;
}

export function googleDocToBlocks(doc: GDocDocument): ConvertedDoc {
  const images: ImageRef[] = [];
  const blocks = tidy(convertElements(doc, doc.body?.content || [], images));
  // A leading TITLE paragraph that repeats the document name becomes the page title only.
  const first = blocks[0];
  if (first?.type === 'heading' && doc.title && plainText(first.content || []).trim() === doc.title.trim()) blocks.shift();
  return { title: (doc.title || 'Untitled').slice(0, 2000), blocks, imageCount: images.filter((i) => i.block.props?.url).length };
}
