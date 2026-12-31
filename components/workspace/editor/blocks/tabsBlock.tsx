'use client';

import React, { useLayoutEffect, useRef, useState } from 'react';
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { createReactBlockSpec, type DefaultReactSuggestionItem } from '@blocknote/react';
import { ChevronLeft, ChevronRight, MoreHorizontal, Pencil, Plus, PanelTop, Trash2 } from 'lucide-react';
import { MenuItem, MenuSeparator, Popover } from '@/components/workspace/ui/Popover';

/**
 * Tabs block (notionprd.md §9.3), designed for BlockNote 0.58 blocks + Yjs:
 *
 *   tabs                      ← this block renders the tab bar (no inline content)
 *     tabPanel {title}        ← one child per tab, in tab order
 *       …any blocks…          ← the tab's content, as the panel's own children
 *
 * Tab content is ordinary nested blocks, so it is edited, synced (Yjs), commented, searched
 * and exported like the rest of the page. Which tab is open is local UI state (not stored):
 * inactive panels are hidden in the DOM of this editor only (scoped to this block, so other
 * editors showing the same document — version previews, presentation — aren't affected).
 * Rename / reorder / delete update the panel blocks. ARIA: tablist / tab / tabpanel with
 * roving focus (←/→/Home/End).
 */

type AnyBlock = { id: string; type: string; props: Record<string, unknown>; children: AnyBlock[] };
/** The editor's block API as used here (the custom blocks aren't in the default-schema typing). */
type TabsEditor = {
  isEditable: boolean;
  updateBlock: (id: string, update: object) => void;
  insertBlocks: (blocks: object[], ref: string, placement: 'before' | 'after') => void;
  removeBlocks: (ids: string[]) => void;
  getParentBlock: (id: string) => AnyBlock | undefined;
  getBlock: (id: string) => AnyBlock | undefined;
  setTextCursorPosition: (id: string, placement?: 'start' | 'end') => void;
  focus: () => void;
  transact: <T>(fn: () => T) => T;
};

const TABS_CSS = `
  .ws-tabs-group { margin-left: 0 !important; padding-left: 0 !important; }
  .ws-tabs-group > .bn-block-outer::before { display: none !important; }
  .bn-block-content[data-content-type="tabPanel"] { padding: 0 !important; min-height: 0 !important; }
`;

const newPanel = (title: string) => ({ type: 'tabPanel', props: { title }, children: [{ type: 'paragraph' }] });

function TabsView({ block, editor }: { block: AnyBlock; editor: TabsEditor }) {
  const panels = block.children.filter((c) => c.type === 'tabPanel');
  const [activeId, setActiveId] = useState<string | null>(panels[0]?.id ?? null);
  const active = panels.find((p) => p.id === activeId) ?? panels[0] ?? null;
  const [menu, setMenu] = useState<{ anchor: HTMLElement; panelId: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const editable = editor.isEditable;
  const panelKey = panels.map((p) => p.id).join(',');

  // Show only the active panel; mark panels up as ARIA tabpanels; drop the nesting indent.
  useLayoutEffect(() => {
    const outer = rootRef.current?.closest('.bn-block-outer') as HTMLElement | null;
    if (!outer) return;
    const ids = new Set(panelKey ? panelKey.split(',') : []);
    const apply = () => {
      const group = outer.querySelector(':scope > .bn-block > .bn-block-group') as HTMLElement | null;
      if (!group) return;
      group.classList.add('ws-tabs-group');
      for (const child of Array.from(group.children) as HTMLElement[]) {
        const id = child.getAttribute('data-id');
        if (!id || !ids.has(id)) continue;
        const show = id === active?.id;
        const display = show ? '' : 'none';
        if (child.style.display !== display) child.style.display = display;
        if (child.getAttribute('role') !== 'tabpanel') {
          child.setAttribute('role', 'tabpanel');
          child.id = `ws-tabpanel-${id}`;
          child.setAttribute('aria-labelledby', `ws-tab-${id}`);
        }
        child.querySelector(':scope > .bn-block > .bn-block-group')?.classList.add('ws-tabs-group');
      }
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(outer, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [active?.id, panelKey]);

  const select = (id: string, focus = false) => {
    setActiveId(id);
    if (focus) tabRefs.current.get(id)?.focus();
  };

  const onTabKey = (e: React.KeyboardEvent, index: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % panels.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + panels.length) % panels.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = panels.length - 1;
    else if (e.key === 'F2' && editable) {
      e.preventDefault();
      startRename(panels[index]);
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      e.stopPropagation();
      select(panels[next].id, true);
    }
  };

  const addTab = () => {
    const title = `Tab ${panels.length + 1}`;
    if (panels.length) editor.insertBlocks([newPanel(title)], panels[panels.length - 1].id, 'after');
    else editor.updateBlock(block.id, { children: [newPanel(title)] });
    // Open the new tab once it exists.
    setTimeout(() => {
      const fresh = editor.getBlock(block.id)?.children.filter((c) => c.type === 'tabPanel');
      const last = fresh?.[fresh.length - 1];
      if (last) setActiveId(last.id);
    }, 0);
  };

  const startRename = (panel: AnyBlock) => {
    setMenu(null);
    setDraft(String(panel.props.title || ''));
    setRenaming(panel.id);
  };

  const commitRename = () => {
    if (renaming) editor.updateBlock(renaming, { props: { title: draft.trim().slice(0, 80) || 'Untitled tab' } });
    setRenaming(null);
  };

  const move = (panelId: string, delta: -1 | 1) => {
    setMenu(null);
    const i = panels.findIndex((p) => p.id === panelId);
    const target = panels[i + delta];
    const panel = editor.getBlock(panelId);
    if (!target || !panel) return;
    editor.transact(() => {
      editor.removeBlocks([panelId]);
      editor.insertBlocks([panel], target.id, delta < 0 ? 'before' : 'after');
    });
    setActiveId(panelId);
  };

  const remove = (panelId: string) => {
    setMenu(null);
    const panel = panels.find((p) => p.id === panelId);
    const hasContent = !!panel?.children.some((c) => c.type !== 'paragraph' || JSON.stringify(c).includes('"text":"'));
    if (hasContent && !window.confirm(`Delete the tab “${String(panel?.props.title || 'Untitled tab')}” and its content?`)) return;
    const i = panels.findIndex((p) => p.id === panelId);
    if (panels.length === 1) editor.removeBlocks([block.id]);
    else {
      editor.removeBlocks([panelId]);
      setActiveId(panels[i === 0 ? 1 : i - 1]?.id ?? null);
    }
  };

  return (
    <div ref={rootRef} contentEditable={false} className="ws-tabs w-full select-none">
      <style>{TABS_CSS}</style>
      <div role="tablist" aria-label="Tabs" className="flex flex-wrap items-center gap-0.5 border-b border-line">
        {panels.map((panel, i) => {
          const selected = panel.id === active?.id;
          const title = String(panel.props.title || 'Untitled tab');
          if (renaming === panel.id) {
            return (
              <input
                key={panel.id}
                autoFocus
                aria-label="Tab name"
                className="input h-7 w-36 py-0 text-sm"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            );
          }
          return (
            <div key={panel.id} className={`group relative -mb-px flex items-center border-b-2 ${selected ? 'border-accent' : 'border-transparent'}`}>
              <button
                ref={(el) => {
                  if (el) tabRefs.current.set(panel.id, el);
                  else tabRefs.current.delete(panel.id);
                }}
                type="button"
                role="tab"
                id={`ws-tab-${panel.id}`}
                aria-selected={selected}
                aria-controls={`ws-tabpanel-${panel.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => select(panel.id)}
                onDoubleClick={() => editable && startRename(panel)}
                onKeyDown={(e) => onTabKey(e, i)}
                className={`max-w-[220px] truncate px-3 py-1.5 text-sm font-medium transition-colors ${selected ? 'text-fg' : 'text-fg-muted hover:text-fg'}`}
                title={editable ? 'Double-click (or F2) to rename' : undefined}
              >
                {title}
              </button>
              {editable && selected && (
                <button
                  type="button"
                  aria-label={`Options for ${title}`}
                  className="btn btn-ghost btn-icon h-6 w-6 text-fg-subtle"
                  onClick={(e) => setMenu({ anchor: e.currentTarget, panelId: panel.id })}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
        {editable && (
          <button type="button" aria-label="Add tab" title="Add tab" className="btn btn-ghost btn-icon btn-sm ml-1 text-fg-subtle" onClick={addTab}>
            <Plus className="h-4 w-4" />
          </button>
        )}
      </div>
      {!panels.length && <p className="px-1 py-2 text-sm text-fg-subtle">{editable ? 'Add a tab to start.' : 'No tabs yet.'}</p>}
      {menu && (
        <Popover open anchor={menu.anchor} onClose={() => setMenu(null)} align="start" width={190}>
          <MenuItem icon={Pencil} onClick={() => startRename(panels.find((p) => p.id === menu.panelId)!)}>
            Rename
          </MenuItem>
          <MenuItem icon={ChevronLeft} disabled={panels[0]?.id === menu.panelId} onClick={() => move(menu.panelId, -1)}>
            Move left
          </MenuItem>
          <MenuItem icon={ChevronRight} disabled={panels[panels.length - 1]?.id === menu.panelId} onClick={() => move(menu.panelId, 1)}>
            Move right
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger onClick={() => remove(menu.panelId)}>
            Delete tab
          </MenuItem>
        </Popover>
      )}
    </div>
  );
}

function TabPanelView({ block, editor }: { block: AnyBlock; editor: TabsEditor }) {
  const inTabs = editor.getParentBlock(block.id)?.type === 'tabs';
  if (!inTabs) {
    // Dragged out of its tabs block: show what it is so the content isn't confusing.
    return (
      <div contentEditable={false} className="flex w-full items-center gap-1.5 py-0.5 text-[12px] font-medium uppercase tracking-wider text-fg-subtle">
        <PanelTop className="h-3.5 w-3.5" /> Tab: {String(block.props.title || 'Untitled tab')}
      </div>
    );
  }
  if (block.children.length) return <div contentEditable={false} className="h-0 w-full" aria-hidden />;
  return (
    <div contentEditable={false} className="w-full py-1">
      {editor.isEditable ? (
        <button
          type="button"
          className="text-sm text-fg-subtle hover:text-fg"
          onClick={() => {
            editor.updateBlock(block.id, { children: [{ type: 'paragraph' }] });
            setTimeout(() => {
              const first = editor.getBlock(block.id)?.children[0];
              if (first) {
                editor.setTextCursorPosition(first.id, 'start');
                editor.focus();
              }
            }, 0);
          }}
        >
          Empty tab · click to add content
        </button>
      ) : (
        <p className="text-sm text-fg-subtle">This tab is empty.</p>
      )}
    </div>
  );
}

/** Register as `tabs: TabsBlock()` and `tabPanel: TabPanelBlock()` in workspaceSchema. */
export const TabsBlock = createReactBlockSpec(
  { type: 'tabs', propSchema: {}, content: 'none' },
  { render: ({ block, editor }) => <TabsView block={block as unknown as AnyBlock} editor={editor as unknown as TabsEditor} /> }
);

export const TabPanelBlock = createReactBlockSpec(
  { type: 'tabPanel', propSchema: { title: { default: 'Tab' } }, content: 'none' },
  { render: ({ block, editor }) => <TabPanelView block={block as unknown as AnyBlock} editor={editor as unknown as TabsEditor} /> }
);

/** Slash-menu item ("/tabs"). */
export function tabsSlashItem(editor: unknown, group = 'Workspace'): DefaultReactSuggestionItem {
  return {
    title: 'Tabs',
    subtext: 'Organise content into named tabs',
    aliases: ['tabs', 'tab', 'tabbed'],
    group,
    icon: <PanelTop className="h-[18px] w-[18px]" />,
    // Custom block types aren't in the helper's default-schema typing (same as the other custom blocks).
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor as never, { type: 'tabs', children: [newPanel('Tab 1'), newPanel('Tab 2')] } as never),
  };
}
