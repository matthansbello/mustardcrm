import { describe, expect, it } from 'vitest';
import { entriesFor, isAllowedAttribute, isAllowedInput, isSafeUrl, offlineKey, OFFLINE_MAX_PAGES, planEviction, type OfflinePageEntry } from '../policy';

const entry = (uid: string, pageId: string, savedAt: number): OfflinePageEntry => ({
  key: offlineKey(uid, pageId),
  uid,
  pageId,
  workspaceId: 'org_mustard',
  title: pageId,
  emoji: null,
  kind: 'page',
  html: '<p>x</p>',
  savedAt,
  lastEditedAt: null,
});

describe('offline cache keying', () => {
  it('keys by uid and page', () => {
    expect(offlineKey('u1', 'p1')).toBe('u1:p1');
    expect(offlineKey('u1', 'p1')).not.toBe(offlineKey('u2', 'p1'));
  });

  it('lists only the signed-in person’s entries, newest first', () => {
    const all = [entry('u1', 'a', 1), entry('u2', 'b', 5), entry('u1', 'c', 3)];
    expect(entriesFor(all, 'u1').map((e) => e.pageId)).toEqual(['c', 'a']);
    expect(entriesFor(all, 'u3')).toEqual([]);
  });

  it('ignores entries whose key does not match their uid (tampered)', () => {
    const forged = { ...entry('u2', 'x', 9), uid: 'u1' };
    expect(entriesFor([forged], 'u1')).toEqual([]);
  });
});

describe('planEviction', () => {
  it('keeps the newest N for this person and drops everyone else’s', () => {
    const mine = Array.from({ length: OFFLINE_MAX_PAGES + 3 }, (_, i) => entry('u1', `p${i}`, i));
    const theirs = [entry('u2', 'q', 1000)];
    const evict = planEviction([...mine, ...theirs], 'u1');
    expect(evict).toContain('u2:q');
    expect(evict).toEqual(expect.arrayContaining(['u1:p0', 'u1:p1', 'u1:p2']));
    expect(evict).toHaveLength(4);
    expect(evict).not.toContain(`u1:p${OFFLINE_MAX_PAGES + 2}`);
  });

  it('respects a custom limit', () => {
    expect(planEviction([entry('u1', 'a', 1), entry('u1', 'b', 2)], 'u1', 1)).toEqual(['u1:a']);
  });
});

describe('HTML allowlist policy', () => {
  it('accepts safe URLs only', () => {
    expect(isSafeUrl('https://example.com')).toBe(true);
    expect(isSafeUrl('/w/org/p/abc')).toBe(true);
    expect(isSafeUrl('mailto:a@b.c')).toBe(true);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl(' JavaScript:alert(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,x')).toBe(false);
    expect(isSafeUrl('//evil.com')).toBe(false);
    expect(isSafeUrl('http://x.com', 'src')).toBe(false);
    expect(isSafeUrl('https://x.com/a.png', 'src')).toBe(true);
  });
  it('allows a small attribute set', () => {
    expect(isAllowedAttribute('a', 'href')).toBe(true);
    expect(isAllowedAttribute('a', 'onclick')).toBe(false);
    expect(isAllowedAttribute('img', 'src')).toBe(true);
    expect(isAllowedAttribute('div', 'style')).toBe(false);
    expect(isAllowedInput('checkbox')).toBe(true);
    expect(isAllowedInput('text')).toBe(false);
  });
});
