import { describe, expect, it } from 'vitest';
import { splitSlides } from '../slides';

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (level: number, text: string) => ({ type: 'heading', props: { level }, content: [{ type: 'text', text }] });
const hr = { type: 'divider' };

describe('splitSlides', () => {
  it('splits at dividers first (dividers are removed)', () => {
    const { rule, slides } = splitSlides([h(1, 'A'), p('a'), hr, h(1, 'B'), hr, hr, p('c')]);
    expect(rule).toBe('divider');
    expect(slides).toEqual([[h(1, 'A'), p('a')], [h(1, 'B')], [p('c')]]);
  });

  it('falls back to H1s, keeping an intro slide', () => {
    const { rule, slides } = splitSlides([p('intro'), h(1, 'A'), p('a'), h(2, 'sub'), h(1, 'B')]);
    expect(rule).toBe('h1');
    expect(slides).toEqual([[p('intro')], [h(1, 'A'), p('a'), h(2, 'sub')], [h(1, 'B')]]);
  });

  it('then H2s, then one slide; drops empty paragraphs', () => {
    expect(splitSlides([h(2, 'A'), h(2, 'B')]).slides).toHaveLength(2);
    const one = splitSlides([p('x'), p(''), p('y'), p('')]);
    expect(one.rule).toBe('none');
    expect(one.slides).toEqual([[p('x'), p('y')]]);
    expect(splitSlides([]).slides).toEqual([]);
  });
});
