'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { listNavIndex } from '@/lib/workspace/shared/a11y';

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** Element the popover is positioned against. */
  anchor: HTMLElement | null;
  children: React.ReactNode;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top' | 'right';
  width?: number;
  className?: string;
  /** Extra elements that count as "inside" (e.g. the anchor), so clicks there don't close. */
  ignoreOutside?: (HTMLElement | null)[];
}

/**
 * Lightweight anchored popover: portals to <body>, flips to stay on screen, closes on
 * outside click and Escape. Flat surface styling matching the CRM (no gradients).
 */
export function Popover({
  open,
  onClose,
  anchor,
  children,
  align = 'start',
  side = 'bottom',
  width,
  className = '',
  ignoreOutside = [],
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [role, setRole] = useState<'menu' | 'dialog'>('dialog');

  // Focus management (Phase 4 a11y): a pure menu gets role="menu" and focus on its first
  // item; focus returns to where it was (usually the anchor) when the popover closes.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      const items = el.querySelectorAll<HTMLElement>('[role="menuitem"]');
      const hasFields = !!el.querySelector('input, select, textarea, [contenteditable="true"]');
      setRole(items.length && !hasFields ? 'menu' : 'dialog');
      const typing = (document.activeElement as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]');
      // Never pull focus out of a field the person is typing in (suggestion popovers).
      if (!el.contains(document.activeElement) && !typing) {
        const first = [...items].find((i) => !i.hasAttribute('disabled'));
        if (first) first.focus();
        else el.focus({ preventScroll: true });
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      const active = document.activeElement;
      if (previous && previous.isConnected && (!active || active === document.body || ref.current?.contains(active))) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const t = e.target as HTMLElement;
    // Arrow keys keep their meaning inside fields.
    if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
    // Only this popover's own items (not a nested popover's).
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), [role="option"]')];
    const next = listNavIndex(e.key, items.indexOf(t), items.length, { wrap: true });
    if (next === null || !items.length) return;
    e.preventDefault();
    items[next].focus();
  };
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth || width || 240;
      const h = el?.offsetHeight || 200;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let top: number;
      let left: number;
      if (side === 'right') {
        left = a.right + 4;
        top = a.top;
        if (left + w > vw - 8) left = Math.max(8, a.left - w - 4);
      } else {
        top = side === 'top' ? a.top - h - 4 : a.bottom + 4;
        if (side === 'bottom' && top + h > vh - 8 && a.top - h - 4 > 8) top = a.top - h - 4;
        left = align === 'end' ? a.right - w : a.left;
      }
      left = Math.min(Math.max(8, left), vw - w - 8);
      top = Math.min(Math.max(8, top), vh - Math.min(h, vh - 16) - 8);
      setPos({ top, left });
    };
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor, align, side, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (anchor?.contains(t)) return;
      if (ignoreOutside.some((el) => el?.contains(t))) return;
      // Clicks inside another popover opened from this one (nested menus) don't close it.
      if ((t as HTMLElement).closest?.('[data-ws-popover]') && !ref.current?.contains(t)) {
        const other = (t as HTMLElement).closest('[data-ws-popover]');
        if (other && Number(other.getAttribute('data-depth')) > Number(ref.current?.getAttribute('data-depth') ?? 0)) return;
      }
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose, anchor, ignoreOutside]);

  if (!open || typeof document === 'undefined') return null;
  const depth = anchor?.closest('[data-ws-popover]') ? Number(anchor.closest('[data-ws-popover]')!.getAttribute('data-depth')) + 1 : 1;

  return createPortal(
    <div
      ref={ref}
      data-ws-popover=""
      data-depth={depth}
      role={role}
      aria-modal={role === 'dialog' ? false : undefined}
      tabIndex={-1}
      onKeyDown={onMenuKeyDown}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width, zIndex: 70 + depth }}
      className={`fixed max-h-[min(70vh,520px)] overflow-y-auto rounded-lg border border-line bg-surface-2 p-1 text-sm shadow-popover ${className}`}
    >
      {children}
    </div>,
    document.body
  );
}

export function MenuItem({
  icon: Icon,
  children,
  onClick,
  danger,
  disabled,
  shortcut,
  active,
}: {
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent) => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors disabled:opacity-40 ${
        danger ? 'text-rose-300 hover:bg-rose-500/10' : active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-3 hover:text-fg'
      }`}
    >
      {Icon && <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="text-[11px] text-fg-subtle">{shortcut}</span>}
    </button>
  );
}

export function MenuSeparator() {
  return <div className="my-1 h-px bg-line" />;
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{children}</p>;
}

/** Popover state bound to the clicked element. */
export function usePopover() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return {
    anchor,
    open: !!anchor,
    toggle: (e: React.MouseEvent<HTMLElement>) => {
      const el = e.currentTarget;
      setAnchor((cur) => (cur ? null : el));
    },
    openAt: (el: HTMLElement | null) => setAnchor(el),
    close: () => setAnchor(null),
  };
}
