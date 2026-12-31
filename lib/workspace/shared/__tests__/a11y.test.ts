import { describe, expect, it } from 'vitest';
import { gridNavIndex, listNavIndex, trapFocusIndex, treeKeyAction } from '../a11y';

describe('listNavIndex', () => {
  it('moves and clamps or wraps', () => {
    expect(listNavIndex('ArrowDown', 0, 3)).toBe(1);
    expect(listNavIndex('ArrowDown', 2, 3)).toBe(2);
    expect(listNavIndex('ArrowDown', 2, 3, { wrap: true })).toBe(0);
    expect(listNavIndex('ArrowUp', 0, 3, { wrap: true })).toBe(2);
    expect(listNavIndex('ArrowUp', -1, 3)).toBe(2);
    expect(listNavIndex('ArrowDown', -1, 3)).toBe(0);
    expect(listNavIndex('Home', 2, 3)).toBe(0);
    expect(listNavIndex('End', 0, 3)).toBe(2);
    expect(listNavIndex('a', 0, 3)).toBeNull();
    expect(listNavIndex('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('gridNavIndex', () => {
  const size = { rows: 3, cols: 4 };
  it('moves within bounds', () => {
    expect(gridNavIndex('ArrowRight', { row: 0, col: 3 }, size)).toEqual({ row: 0, col: 3 });
    expect(gridNavIndex('ArrowDown', { row: 1, col: 1 }, size)).toEqual({ row: 2, col: 1 });
    expect(gridNavIndex('ArrowUp', { row: 0, col: 1 }, size)).toEqual({ row: 0, col: 1 });
    expect(gridNavIndex('Home', { row: 1, col: 2 }, size)).toEqual({ row: 1, col: 0 });
    expect(gridNavIndex('End', { row: 1, col: 0 }, size, true)).toEqual({ row: 2, col: 3 });
    expect(gridNavIndex('Tab', { row: 1, col: 0 }, size)).toBeNull();
  });
});

describe('treeKeyAction', () => {
  it('follows the WAI-ARIA tree pattern', () => {
    expect(treeKeyAction('ArrowRight', { hasChildren: true, expanded: false, hasParent: false })).toBe('expand');
    expect(treeKeyAction('ArrowRight', { hasChildren: true, expanded: true, hasParent: false })).toBe('first-child');
    expect(treeKeyAction('ArrowRight', { hasChildren: false, expanded: false, hasParent: true })).toBeNull();
    expect(treeKeyAction('ArrowLeft', { hasChildren: true, expanded: true, hasParent: true })).toBe('collapse');
    expect(treeKeyAction('ArrowLeft', { hasChildren: false, expanded: false, hasParent: true })).toBe('parent');
    expect(treeKeyAction('ArrowLeft', { hasChildren: false, expanded: false, hasParent: false })).toBeNull();
  });
});

describe('trapFocusIndex', () => {
  it('wraps at the ends only', () => {
    expect(trapFocusIndex(2, 3, false)).toBe(0);
    expect(trapFocusIndex(0, 3, true)).toBe(2);
    expect(trapFocusIndex(1, 3, false)).toBeNull();
    expect(trapFocusIndex(-1, 3, false)).toBe(0);
    expect(trapFocusIndex(-1, 3, true)).toBe(2);
    expect(trapFocusIndex(0, 0, false)).toBeNull();
  });
});
