/**
 * Keyboard-navigation maths shared by the sidebar tree, menus, grids and focus traps
 * (Phase 4 accessibility). Pure: the components own the DOM.
 */

/** Next index in a vertical list for a key, or null when the key isn't a list key. */
export function listNavIndex(key: string, current: number, count: number, opts: { wrap?: boolean } = {}): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : current >= last ? (opts.wrap ? 0 : last) : current + 1;
    case 'ArrowUp':
      return current < 0 ? last : current <= 0 ? (opts.wrap ? last : 0) : current - 1;
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/** Next cell in a grid (arrow keys, Home/End within a row, Ctrl+Home/End for the corners). */
export function gridNavIndex(
  key: string,
  pos: { row: number; col: number },
  size: { rows: number; cols: number },
  ctrl = false
): { row: number; col: number } | null {
  if (size.rows <= 0 || size.cols <= 0) return null;
  const clampRow = (r: number) => Math.max(0, Math.min(size.rows - 1, r));
  const clampCol = (c: number) => Math.max(0, Math.min(size.cols - 1, c));
  switch (key) {
    case 'ArrowDown':
      return { row: clampRow(pos.row + 1), col: pos.col };
    case 'ArrowUp':
      return { row: clampRow(pos.row - 1), col: pos.col };
    case 'ArrowRight':
      return { row: pos.row, col: clampCol(pos.col + 1) };
    case 'ArrowLeft':
      return { row: pos.row, col: clampCol(pos.col - 1) };
    case 'Home':
      return ctrl ? { row: 0, col: 0 } : { row: pos.row, col: 0 };
    case 'End':
      return ctrl ? { row: size.rows - 1, col: size.cols - 1 } : { row: pos.row, col: size.cols - 1 };
    default:
      return null;
  }
}

/** Tree keys: what ArrowRight / ArrowLeft should do for an item. */
export function treeKeyAction(key: string, item: { hasChildren: boolean; expanded: boolean; hasParent: boolean }): 'expand' | 'collapse' | 'first-child' | 'parent' | null {
  if (key === 'ArrowRight') {
    if (!item.hasChildren) return null;
    return item.expanded ? 'first-child' : 'expand';
  }
  if (key === 'ArrowLeft') {
    if (item.hasChildren && item.expanded) return 'collapse';
    return item.hasParent ? 'parent' : null;
  }
  return null;
}

/**
 * Focus trap: where Tab / Shift+Tab should go from `current` among `count` focusable
 * elements, or null to let the browser move focus normally (inside the range).
 */
export function trapFocusIndex(current: number, count: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (current < 0) return shift ? count - 1 : 0;
  if (shift && current === 0) return count - 1;
  if (!shift && current === count - 1) return 0;
  return null;
}

/** Selector for elements that can take keyboard focus. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');
