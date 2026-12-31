'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { ChevronRight, Copy, Link2, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { MenuItem, MenuSeparator, Popover, usePopover } from '@/components/workspace/ui/Popover';
import { copyPageLink, createAndOpen, duplicateAndOpen, movePage, toggleFavorite, trashWithUndo } from '@/lib/workspace/client/actions';
import { updatePage } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { childrenOf, hasVisibleChildren, pageHref, privateRoots, teamspaceRoots } from '@/lib/workspace/client/tree';
import { canEdit } from '@/lib/workspace/shared/permissions';
import type { ParentRef } from '@/lib/workspace/shared/schemas';

import { keyAfter, keyBetween, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';
import { listNavIndex, treeKeyAction } from '@/lib/workspace/shared/a11y';

const EXPANDED_KEY = 'mustard-ws:expanded';

/** Expanded tree rows, persisted per browser (spec §6.2). */
export function useExpanded() {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const raw = localStorage.getItem(EXPANDED_KEY);
      if (raw) setExpanded(new Set(JSON.parse(raw) as string[]));
    } catch {
      // ignore
    }
  }, []);
  const toggle = useCallback((id: string, open?: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      const shouldOpen = open ?? !next.has(id);
      if (shouldOpen) next.add(id);
      else next.delete(id);
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next].slice(-500)));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  return { expanded, toggle };
}

type DropPosition = 'before' | 'after' | 'inside';
interface DropTarget {
  id: string;
  position: DropPosition;
}

interface DndState {
  target: DropTarget | null;
  draggingId: string | null;
}
const DndStateContext = React.createContext<DndState>({ target: null, draggingId: null });

/** The parent a page sits under, derived from the page itself. */
function parentRefOf(page: Page): ParentRef {
  if (page.parentType === 'page' && page.parentId) return { type: 'page', id: page.parentId };
  if (page.parentType === 'teamspace' && page.parentId) return { type: 'teamspace', id: page.parentId };
  return { type: 'private' };
}

function siblingsOf(pages: Record<string, Page>, page: Page, uid: string): Page[] {
  if (page.parentType === 'page' && page.parentId) return childrenOf(pages, page.parentId);
  if (page.parentType === 'teamspace' && page.parentId) return teamspaceRoots(pages, page.parentId);
  return privateRoots(pages, uid);
}

/**
 * One drag-and-drop context for the whole sidebar, so pages can be dragged between
 * sections (teamspace ⇄ private) as well as reordered and nested.
 */
export function PageTreeDnd({ children, toggle }: { children: React.ReactNode; toggle: (id: string, open?: boolean) => void }) {
  const pages = useWorkspaceStore((s) => s.pages);
  const principals = useWorkspaceStore((s) => s.principals);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));

  const onDragMove = (e: DragMoveEvent) => {
    const over = e.over;
    if (!over || over.id === e.active.id) return setTarget(null);
    const overPage = pages[String(over.id)];
    if (!overPage) return setTarget(null);
    // Never drop a page inside its own subtree.
    if (overPage.ancestorIds.includes(String(e.active.id))) return setTarget(null);
    const pointer = e.activatorEvent as PointerEvent;
    const y = (pointer?.clientY ?? 0) + e.delta.y;
    const rel = (y - over.rect.top) / over.rect.height;
    const position: DropPosition = rel < 0.28 ? 'before' : rel > 0.72 ? 'after' : 'inside';
    if (position === 'inside' && (!canEdit(overPage, principals) || overPage.isDatabaseContainer)) return setTarget(null);
    setTarget({ id: overPage.id, position });
  };

  const reset = () => {
    setActiveId(null);
    setTarget(null);
  };

  const onDragEnd = async (e: DragEndEvent) => {
    const dragged = pages[String(e.active.id)];
    const t = target;
    reset();
    if (!dragged || !t) return;
    const overPage = pages[t.id];
    if (!overPage) return;

    if (t.position === 'inside') {
      toggle(overPage.id, true);
      await movePage(dragged, { type: 'page', id: overPage.id }, keyAfter(lastKey(childrenOf(pages, overPage.id))));
      return;
    }

    const siblings = siblingsOf(pages, overPage, uid).filter((p) => p.id !== dragged.id);
    const idx = siblings.findIndex((p) => p.id === overPage.id);
    const before = t.position === 'before' ? siblings[idx - 1] : overPage;
    const after = t.position === 'before' ? overPage : siblings[idx + 1];
    const sortKey = keyBetween(before?.sortKey ?? null, after?.sortKey ?? null);
    const from = parentRefOf(dragged);
    const to = parentRefOf(overPage);
    const sameParent = from.type === to.type && ('id' in from ? from.id : '') === ('id' in to ? to.id : '');

    if (sameParent) {
      // Reorder only: a client write of sortKey (allowed by rules), no ACL change.
      useWorkspaceStore.getState().upsertPage({ ...dragged, sortKey });
      updatePage(dragged.id, { sortKey }).catch((err) => toast.error(err, 'Could not reorder.'));
    } else {
      await movePage(dragged, to, sortKey);
    }
  };

  const active = activeId ? pages[activeId] : null;
  const state = useMemo(() => ({ target, draggingId: activeId }), [target, activeId]);

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={reset}>
      <DndStateContext.Provider value={state}>{children}</DndStateContext.Provider>
      <DragOverlay dropAnimation={null}>
        {active ? (
          <div className="flex h-8 items-center gap-2 rounded-md border border-line bg-surface-3 px-2 text-sm text-fg shadow-popover">
            <PageIcon icon={active.icon} isDatabase={active.isDatabaseContainer} />
            <span className="truncate">{active.title || 'Untitled'}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

interface TreeProps {
  roots: Page[];
  expanded: Set<string>;
  toggle: (id: string, open?: boolean) => void;
  onNavigate?: () => void;
  emptyLabel?: string;
  /** Favorites list rows: no drag and drop. */
  static?: boolean;
  /** Accessible name of the tree (e.g. the section it's in). */
  label?: string;
}

/** ↑/↓/Home/End move between visible pages of one tree (WAI-ARIA tree pattern). */
function onTreeKeyDown(e: React.KeyboardEvent<HTMLUListElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.altKey || e.metaKey || e.ctrlKey) return;
  const links = [...e.currentTarget.querySelectorAll<HTMLAnchorElement>('a[data-tree-link]')];
  const i = links.indexOf(document.activeElement as HTMLAnchorElement);
  if (i < 0 && !links.some((l) => l.parentElement?.contains(document.activeElement))) return;
  const next = listNavIndex(e.key, i, links.length);
  if (next === null) return;
  e.preventDefault();
  links[next]?.focus();
}

/** A list of root pages with their expandable sub-trees. Must be inside <PageTreeDnd>. */
export function PageTree({ roots, expanded, toggle, onNavigate, emptyLabel, static: isStatic, label }: TreeProps) {
  // A tree must contain tree items, so an empty section is plain text.
  if (roots.length === 0) return emptyLabel ? <p className="px-2 py-1 text-[12px] text-fg-subtle">{emptyLabel}</p> : null;
  return (
    <ul role="tree" aria-label={label || 'Pages'} onKeyDown={onTreeKeyDown} className="space-y-px">
      {roots.map((page) => (
        <TreeRow key={page.id} page={page} depth={0} expanded={expanded} toggle={toggle} onNavigate={onNavigate} isStatic={isStatic} />
      ))}
    </ul>
  );
}

interface RowProps {
  page: Page;
  depth: number;
  expanded: Set<string>;
  toggle: (id: string, open?: boolean) => void;
  onNavigate?: () => void;
  isStatic?: boolean;
}

function TreeRow({ page, depth, expanded, toggle, onNavigate, isStatic }: RowProps) {
  const { target, draggingId } = React.useContext(DndStateContext);
  const router = useRouter();
  const params = useParams<{ pageId?: string }>();
  const pages = useWorkspaceStore((s) => s.pages);
  const principals = useWorkspaceStore((s) => s.principals);
  const favorites = useWorkspaceStore((s) => s.favorites);
  const isOpen = expanded.has(page.id);
  const kids = useMemo(() => (isOpen ? childrenOf(pages, page.id) : []), [isOpen, pages, page.id]);
  const hasKids = useMemo(() => hasVisibleChildren(pages, page.id), [pages, page.id]);
  const editable = canEdit(page, principals);
  const isActive = params?.pageId === page.id;
  const isFav = favorites.some((f) => f.pageId === page.id);
  const menu = usePopover();

  // Favorites rows render the same page a second time: keep them out of drag and drop.
  const dndId = isStatic ? `fav:${page.id}` : page.id;
  const drag = useDraggable({ id: dndId, disabled: !editable || isStatic });
  const drop = useDroppable({ id: dndId, disabled: isStatic });
  const setRef = (el: HTMLElement | null) => {
    drag.setNodeRef(el);
    drop.setNodeRef(el);
  };
  const t = !isStatic && target?.id === page.id ? target.position : null;

  const addChild = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    toggle(page.id, true);
    await createAndOpen((href) => router.push(href), { type: 'page', id: page.id }, { sortKey: keyAfter(lastKey(childrenOf(pages, page.id))) });
    onNavigate?.();
  };

  return (
    <li role="treeitem" aria-expanded={hasKids ? isOpen : undefined} aria-selected={isActive} aria-level={depth + 1}>
      <div
        ref={setRef}
        {...drag.listeners}
        // No drag.attributes: dragging is pointer-only, and its role/tabindex would make
        // this wrapper a second, unlabeled tab stop next to the page link.
        role="none"
        style={{ paddingLeft: 4 + depth * 14 }}
        className={`group relative flex h-8 items-center gap-1 rounded-md pr-1 text-sm transition-colors lg:h-7 ${
          isActive ? 'bg-surface-3 font-medium text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
        } ${draggingId === page.id ? 'opacity-40' : ''} ${t === 'inside' ? 'bg-accent-soft ring-1 ring-accent/50' : ''}`}
      >
        {t === 'before' && <span className="pointer-events-none absolute -top-px left-2 right-1 h-0.5 rounded bg-accent" />}
        {t === 'after' && <span className="pointer-events-none absolute -bottom-px left-2 right-1 h-0.5 rounded bg-accent" />}
        <button
          type="button"
          aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${page.title || 'Untitled'}`}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            toggle(page.id);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg ${hasKids ? '' : 'opacity-0 group-hover:opacity-60'}`}
        >
          <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        </button>
        <Link
          href={pageHref(page.workspaceId, page.id)}
          onClick={onNavigate}
          draggable={false}
          data-tree-link=""
          aria-current={isActive ? 'page' : undefined}
          onKeyDown={(e) => {
            const action = treeKeyAction(e.key, { hasChildren: hasKids, expanded: isOpen, hasParent: depth > 0 });
            if (!action) return;
            e.preventDefault();
            const item = e.currentTarget.closest('[role="treeitem"]');
            if (action === 'expand') toggle(page.id, true);
            else if (action === 'collapse') toggle(page.id, false);
            else if (action === 'first-child') item?.querySelector<HTMLAnchorElement>(':scope > [role="group"] a[data-tree-link]')?.focus();
            else item?.parentElement?.closest('[role="treeitem"]')?.querySelector<HTMLAnchorElement>('a[data-tree-link]')?.focus();
          }}
          className="flex min-w-0 flex-1 items-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-accent/60 rounded"
        >
          <PageIcon icon={page.icon} isDatabase={page.isDatabaseContainer} />
          <span className="truncate">{page.title || 'Untitled'}</span>
        </Link>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" aria-label={`Actions for ${page.title || 'Untitled'}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={menu.toggle} className="flex h-5 w-5 items-center justify-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg">
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
          {editable && !page.isDatabaseContainer && (
            <button type="button" aria-label="Add a page inside" onClick={addChild} className="flex h-5 w-5 items-center justify-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg">
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <Popover open={menu.open} anchor={menu.anchor} onClose={menu.close} width={220}>
        <MenuItem icon={Star} onClick={() => { menu.close(); void toggleFavorite(page); }}>
          {isFav ? 'Remove from favorites' : 'Add to favorites'}
        </MenuItem>
        <MenuItem icon={Link2} onClick={() => { menu.close(); void copyPageLink(page); }}>
          Copy link
        </MenuItem>
        <MenuItem icon={Copy} onClick={() => { menu.close(); void duplicateAndOpen((h) => router.push(h), page); }}>
          Duplicate
        </MenuItem>
        {editable && (
          <>
            <MenuSeparator />
            <MenuItem
              icon={Trash2}
              danger
              onClick={() => {
                menu.close();
                void trashWithUndo(page, () => {
                  if (isActive || page.ancestorIds.includes(params?.pageId || '')) router.push(`/w/${page.workspaceId}`);
                });
              }}
            >
              Move to trash
            </MenuItem>
          </>
        )}
      </Popover>

      {isOpen && (
        <ul role="group" className="space-y-px">
          {kids.length === 0 && !page.isDatabaseContainer && (
            <li role="none" style={{ paddingLeft: 30 + depth * 14 }} className="py-1 text-[12px] text-fg-subtle">
              No pages inside
            </li>
          )}
          {kids.map((child) => (
            <TreeRow key={child.id} page={child} depth={depth + 1} expanded={expanded} toggle={toggle} onNavigate={onNavigate} isStatic={isStatic} />
          ))}
        </ul>
      )}
    </li>
  );
}
