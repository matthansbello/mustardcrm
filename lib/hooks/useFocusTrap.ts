'use client';
/**
 * Keep keyboard focus inside a dialog while it's open (WCAG 2.4.3 / 2.1.2): moves focus in
 * on open (the autofocused field, else the first focusable element, else the container),
 * wraps Tab / Shift+Tab, and returns focus to where it was on close.
 */
import { useEffect, type RefObject } from 'react';
import { FOCUSABLE_SELECTOR, trapFocusIndex } from '@/lib/workspace/shared/a11y';

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const root = ref.current;
      if (!root || root.contains(document.activeElement)) return;
      const auto = root.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      // Prefer the first field or body control over the header's Close button.
      const list = focusables(root);
      const target = auto || list.find((el) => el.getAttribute('aria-label') !== 'Close') || list[0];
      if (target) target.focus();
      else {
        root.setAttribute('tabindex', '-1');
        root.focus();
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const root = ref.current;
      if (!root) return;
      // Focus elsewhere (a nested modal, or a popover portaled outside this dialog) is
      // managed there; only pull focus back from the page body.
      const t = e.target as HTMLElement;
      if (!root.contains(t) && t !== document.body) return;
      const list = focusables(root);
      const next = trapFocusIndex(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
      if (next === null) return;
      e.preventDefault();
      list[next].focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [ref, active]);
}
