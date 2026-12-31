import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { YDOC_FRAGMENT } from '../../../shared/config';
import { chunkLines, chunkText, embeddingInput, textHash, textLines, ydocLines } from '../chunk';
import { INDEX_DEBOUNCE_MS, INDEX_MAX_DELAY_MS, indexRelevantChange, nextDueAt } from '../indexer';

const words = (n: number, prefix = 'w') => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');

describe('chunker', () => {
  it('keeps short text in one chunk', () => {
    const chunks = chunkText('Hello world\nSecond line');
    expect(chunks).toEqual([{ index: 0, text: 'Hello world\nSecond line', heading: null }]);
  });

  it('splits at ~800 tokens with ~100 tokens of overlap', () => {
    // 2000 words of ~5 chars ≈ 12 000 chars ≈ 3000 tokens.
    const text = Array.from({ length: 200 }, (_, i) => `Sentence ${i} ${words(9, `s${i}x`)}.`).join('\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(800 * 4 + 50);
    // Each chunk after the first begins with the tail of the previous one.
    for (let i = 1; i < chunks.length; i++) {
      const head = chunks[i].text.slice(0, 60);
      expect(chunks[i - 1].text).toContain(head.split('\n')[0].slice(0, 40));
    }
    // Overlap is bounded (≈100 tokens ≈ 400 chars).
    const overlap = chunks[1].text.split('\n')[0];
    expect(overlap.length).toBeLessThanOrEqual(420);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });

  it('starts a new chunk at a heading once the current one is reasonably full', () => {
    const body = words(400); // ~2000 chars ≈ 60% of a chunk
    const chunks = chunkText(`# Intro\n${body}\n# Pricing\nThe price is 10.`);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].heading).toBe('Intro');
    expect(chunks[1].heading).toBe('Pricing');
    expect(chunks[1].text.startsWith('# Pricing')).toBe(true);
  });

  it('keeps small sections together and remembers the first heading', () => {
    const chunks = chunkText('# A\nalpha\n# B\nbeta');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading).toBe('A');
  });

  it('splits a single huge line at word boundaries', () => {
    const chunks = chunkLines([{ text: words(3000) }]);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(3200 + 10);
    // No word is cut in half.
    for (const c of chunks) for (const w of c.text.split(/\s+/)) expect(w).toMatch(/^w\d+$/);
  });

  it('respects custom sizes', () => {
    const chunks = chunkText(words(1000), { maxTokens: 100, overlapTokens: 0 });
    expect(chunks.length).toBeGreaterThanOrEqual(10);
  });

  it('reads headings, lists and to-dos from a Yjs document', () => {
    const doc = new Y.Doc();
    const group = new Y.XmlElement('blockGroup');
    doc.getXmlFragment(YDOC_FRAGMENT).insert(0, [group]);
    const add = (type: string, text: string, attrs: Record<string, unknown> = {}) => {
      const container = new Y.XmlElement('blockContainer');
      group.insert(group.length, [container]);
      const el = new Y.XmlElement(type);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
      container.insert(0, [el]);
      const t = new Y.XmlText();
      el.insert(0, [t]);
      t.insert(0, text);
    };
    add('heading', 'Plan', { level: 2 });
    add('paragraph', 'Some text');
    add('checkListItem', 'Ship it', { checked: true });
    add('bulletListItem', 'Point');
    expect(ydocLines(doc)).toEqual([{ text: 'Plan', heading: 2 }, { text: 'Some text' }, { text: '[x] Ship it' }, { text: '• Point' }]);
  });

  it('markdown headings in plain text', () => {
    expect(textLines('## Hi\n\ntext')).toEqual([{ text: 'Hi', heading: 2 }, { text: 'text' }]);
  });

  it('embedding input carries title and heading', () => {
    expect(embeddingInput('Roadmap', { text: 'Q1 goals', heading: 'Goals' })).toBe('Roadmap\nGoals\nQ1 goals');
    expect(embeddingInput('', { text: 'x', heading: null })).toBe('Untitled\nx');
  });

  it('text hash is stable and change-sensitive', () => {
    expect(textHash('abc')).toBe(textHash('abc'));
    expect(textHash('abc')).not.toBe(textHash('abd'));
    expect(textHash('abc')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('index scheduling (debounce)', () => {
  const now = new Date('2026-12-30T10:00:00.000Z');
  it('first edit schedules after the debounce window', () => {
    expect(nextDueAt(null, now)).toEqual({ dueAt: new Date(now.getTime() + INDEX_DEBOUNCE_MS).toISOString(), firstQueuedAt: now.toISOString() });
  });
  it('repeated edits push it back, but never beyond the max delay', () => {
    const first = new Date(now.getTime() - INDEX_MAX_DELAY_MS + 30_000).toISOString();
    const next = nextDueAt({ dueAt: new Date(now.getTime() + 10_000).toISOString(), firstQueuedAt: first }, now);
    // Capped at firstQueuedAt + max delay (30 s from now), which is within 30 s of the current dueAt → no write.
    expect(next).toBeNull();
    const later = nextDueAt({ dueAt: new Date(now.getTime() + 5_000).toISOString(), firstQueuedAt: now.toISOString() }, new Date(now.getTime() + 60_000));
    expect(later?.firstQueuedAt).toBe(now.toISOString());
  });
  it('only index-relevant changes re-queue', () => {
    const base = { title: 'A', lastEditedAt: '1', aclReaders: ['x'], properties: {} };
    expect(indexRelevantChange(base, { ...base })).toBe(false);
    expect(indexRelevantChange(base, { ...base, title: 'B' })).toBe(true);
    expect(indexRelevantChange(base, { ...base, aiExcluded: true })).toBe(true);
    expect(indexRelevantChange(base, { ...base, aclReaders: ['y'] })).toBe(true);
    expect(indexRelevantChange(null, base)).toBe(true);
  });
});
