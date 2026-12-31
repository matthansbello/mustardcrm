/**
 * Presentation mode (notionprd.md §9.3): split a page's top-level blocks into slides.
 *
 * Rule, in order:
 *  1. If the page has a top-level divider, every divider ends a slide (dividers aren't shown).
 *  2. Otherwise each top-level H1 starts a new slide (content before the first H1 is a slide).
 *  3. Otherwise the same with H2.
 *  4. Otherwise the whole page is one slide.
 * Empty slides (e.g. two dividers in a row, trailing empty paragraphs) are dropped.
 * Pure: works on BlockNote blocks and Markdown blocks alike.
 */
export interface SlideBlock {
  type: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: unknown[];
}

export type SlideRule = 'divider' | 'h1' | 'h2' | 'none';

function isEmpty(block: SlideBlock): boolean {
  if (block.type !== 'paragraph') return false;
  if (block.children?.length) return false;
  const c = block.content;
  if (!c) return true;
  if (Array.isArray(c)) return c.every((r) => typeof r === 'object' && r !== null && 'text' in r && !String((r as { text: unknown }).text).trim());
  return false;
}

const isHeading = (b: SlideBlock, level: number) => b.type === 'heading' && Number(b.props?.level ?? 1) === level;

export function splitSlides<T extends SlideBlock>(blocks: T[]): { rule: SlideRule; slides: T[][] } {
  let rule: SlideRule = 'none';
  if (blocks.some((b) => b.type === 'divider')) rule = 'divider';
  else if (blocks.some((b) => isHeading(b, 1))) rule = 'h1';
  else if (blocks.some((b) => isHeading(b, 2))) rule = 'h2';

  const slides: T[][] = [];
  let current: T[] = [];
  const push = () => {
    const kept = current.filter((b) => !isEmpty(b));
    if (kept.length) slides.push(kept);
    current = [];
  };
  for (const b of blocks) {
    if (rule === 'divider' && b.type === 'divider') {
      push();
      continue;
    }
    if ((rule === 'h1' && isHeading(b, 1)) || (rule === 'h2' && isHeading(b, 2))) push();
    current.push(b);
  }
  push();
  return { rule, slides };
}
