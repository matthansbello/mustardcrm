'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowUpRight, Boxes, Contact, ChevronDown, Home, Inbox, FileInput, Keyboard, LayoutTemplate, Lock, Plus, Search, Settings, Table2, Trash2, X } from 'lucide-react';
// Code-split dialogs: mounted only while open.
import { ImportFromGoogle, TemplateGallery } from '@/components/workspace/lazyDialogs';
import { SidebarImportButton } from '@/components/workspace/import/SidebarImportButton';
import { AiCreateSidebarButton } from '@/components/workspace/ai/AiEntryPoints';
import { useUnreadCount } from '@/lib/workspace/client/collabHooks';
import { AskAiNavButton } from '@/components/workspace/ai/AskAiNavButton';
import { LogoMark } from '@/components/brand/Logo';
import { Avatar } from '@/components/ui/Avatar';
import { MenuItem, Popover, usePopover } from '@/components/workspace/ui/Popover';
import { createAndOpen } from '@/lib/workspace/client/actions';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { privateRoots, teamspaceRoots } from '@/lib/workspace/client/tree';
import { APP_NAME } from '@/lib/workspace/shared/config';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import { bySortKey, keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';
import { PageTree, PageTreeDnd, useExpanded } from './PageTree';

interface Props {
  open: boolean;
  onClose: () => void;
  onQuickFind: () => void;
  onShortcuts: () => void;
}

export function WorkspaceSidebar({ open, onClose, onQuickFind, onShortcuts }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const { workspace, member, teamspaces, pages, pagesLoaded, favorites } = useWorkspaceStore();
  const { expanded, toggle } = useExpanded();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const wsId = workspace?.id || '';
  const uid = member?.uid || '';

  const favoritePages = useMemo(
    () =>
      [...favorites]
        .sort(bySortKey)
        .map((f) => pages[f.pageId])
        .filter((p): p is Page => !!p && !p.deletedAt && !p.archivedAt),
    [favorites, pages]
  );
  const privatePages = useMemo(() => privateRoots(pages, uid), [pages, uid]);
  const unread = useUnreadCount();
  // Only teamspaces you belong to appear here; browse the rest from Teamspaces.
  const sortedTeamspaces = useMemo(
    () => teamspaces.filter((t) => !t.archivedAt && (member?.teamspaceIds || []).includes(t.id)).sort(bySortKey),
    [teamspaces, member?.teamspaceIds]
  );

  const navigate = (href: string) => {
    router.push(href);
    onClose();
  };

  const newPage = (parent: ParentRef, roots: Page[], kind: 'page' | 'database' = 'page') =>
    createAndOpen(navigate, parent, { kind, sortKey: keyAfter(lastKey(roots)) });

  const NavLink = ({ href, icon: Icon, label, exact, badge }: { href: string; icon: typeof Home; label: string; exact?: boolean; badge?: number }) => {
    const active = exact ? pathname === href : pathname?.startsWith(href);
    return (
      <Link
        href={href}
        onClick={onClose}
        aria-current={active ? 'page' : undefined}
        className={`flex h-9 items-center gap-2.5 rounded-md px-2 text-sm transition-colors lg:h-8 ${
          active ? 'bg-surface-3 font-medium text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
        }`}
      >
        <Icon className={`h-4 w-4 ${active ? 'text-accent-fg' : ''}`} strokeWidth={1.75} />
        {label}
        {!!badge && (
          <span className="ml-auto rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-white" aria-label={`${badge} unread`}>
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </Link>
    );
  };

  return (
    <aside
      aria-label="Workspace navigation"
      className={`fixed left-0 top-0 z-50 flex h-dvh w-[min(18rem,85vw)] flex-col border-r border-line bg-surface transition-transform duration-200 lg:w-64 lg:translate-x-0 ${
        open ? 'translate-x-0' : '-translate-x-full'
      }`}
    >
      {/* Brand + workspace switcher */}
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-line pl-2 pr-2">
        <WorkspaceSwitcher name={workspace?.name || APP_NAME} />
        <button onClick={onClose} aria-label="Close navigation" className="btn btn-ghost btn-icon btn-sm lg:hidden">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-0.5 px-3 pt-3">
        <button
          type="button"
          onClick={onQuickFind}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
        >
          <Search className="h-4 w-4" strokeWidth={1.75} />
          Search
          <span className="kbd ml-auto">⌘K</span>
        </button>
        <AskAiNavButton />
        <NavLink href={`/w/${wsId}`} icon={Home} label="Home" exact />
        <NavLink href={`/w/${wsId}/inbox`} icon={Inbox} label="Inbox" badge={unread} />
        <NavLink href={`/w/${wsId}/settings`} icon={Settings} label="Settings & members" />
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3" aria-label="Pages">
        <PageTreeDnd toggle={toggle}>
          {favoritePages.length > 0 && (
            <Section label="Favorites" collapsed={!!collapsed.fav} onToggle={() => setCollapsed((c) => ({ ...c, fav: !c.fav }))}>
              <PageTree roots={favoritePages} expanded={expanded} toggle={toggle} onNavigate={onClose} static label="Favorites" />
            </Section>
          )}

          {member?.role !== 'guest' &&
            sortedTeamspaces.map((ts) => {
              const roots = teamspaceRoots(pages, ts.id);
              return (
                <Section
                  key={ts.id}
                  label={ts.name}
                  icon={ts.icon}
                  collapsed={!!collapsed[ts.id]}
                  onToggle={() => setCollapsed((c) => ({ ...c, [ts.id]: !c[ts.id] }))}
                  onAdd={() => void newPage({ type: 'teamspace', id: ts.id }, roots)}
                  onAddDatabase={() => void newPage({ type: 'teamspace', id: ts.id }, roots, 'database')}
                >
                  <PageTree
                    roots={roots}
                    expanded={expanded}
                    toggle={toggle}
                    onNavigate={onClose}
                    emptyLabel={pagesLoaded ? 'No pages yet' : 'Loading…'}
                    label={ts.name}
                  />
                </Section>
              );
            })}

          <Section
            label="Private"
            icon={<Lock className="h-3 w-3" />}
            collapsed={!!collapsed.private}
            onToggle={() => setCollapsed((c) => ({ ...c, private: !c.private }))}
            onAdd={() => void newPage({ type: 'private' }, privatePages)}
            onAddDatabase={() => void newPage({ type: 'private' }, privatePages, 'database')}
          >
            <PageTree
              roots={privatePages}
              expanded={expanded}
              toggle={toggle}
              onNavigate={onClose}
              emptyLabel={pagesLoaded ? 'Only you can see pages here' : 'Loading…'}
              label="Private"
            />
          </Section>
        </PageTreeDnd>
      </nav>

      <div className="space-y-0.5 border-t border-line px-3 py-2">
        {member?.role !== 'guest' && <NavLink href={`/w/${wsId}/teamspaces`} icon={Boxes} label="Teamspaces" />}
        <button
          type="button"
          onClick={() => setTemplatesOpen(true)}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
        >
          <LayoutTemplate className="h-4 w-4" strokeWidth={1.75} />
          Templates
        </button>
        {templatesOpen && <TemplateGallery open onClose={() => setTemplatesOpen(false)} />}
        <AiCreateSidebarButton onNavigate={onClose} />
        {member?.role !== 'guest' && (
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
          >
            <FileInput className="h-4 w-4" strokeWidth={1.75} />
            Import from Google
          </button>
        )}
        {importOpen && <ImportFromGoogle open onClose={() => setImportOpen(false)} />}
        <SidebarImportButton />
        <NavLink href={`/w/${wsId}/trash`} icon={Trash2} label="Trash" />
        {member?.role !== 'guest' && (
          <Link
            href="/dashboard"
            onClick={onClose}
            className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
          >
            <Contact className="h-4 w-4" strokeWidth={1.75} />
            Mustard CRM
            <ArrowUpRight className="ml-auto h-3.5 w-3.5 text-fg-subtle" />
          </Link>
        )}
        <button
          type="button"
          onClick={onShortcuts}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
        >
          <Keyboard className="h-4 w-4" strokeWidth={1.75} />
          Keyboard shortcuts
          <span className="kbd ml-auto">?</span>
        </button>
      </div>
    </aside>
  );
}

function WorkspaceSwitcher({ name }: { name: string }) {
  const pop = usePopover();
  const member = useWorkspaceStore((s) => s.member);
  return (
    <>
      <button
        type="button"
        onClick={pop.toggle}
        aria-haspopup="menu"
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
      >
        <LogoMark size={22} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate font-display text-[15px] font-semibold text-fg">{name}</p>
          <p className="truncate text-[11px] text-fg-subtle">{APP_NAME}</p>
        </div>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
      </button>
      <Popover open={pop.open} anchor={pop.anchor} onClose={pop.close} width={248}>
        <div className="flex items-center gap-2.5 px-2 py-2">
          <Avatar name={member?.displayName} email={member?.email} src={member?.photoURL} size="sm" />
          <div className="min-w-0">
            <p className="truncate text-[13px] text-fg">{member?.displayName}</p>
            <p className="truncate text-[11px] capitalize text-fg-subtle">{member?.role} · {member?.email}</p>
          </div>
        </div>
        <div className="my-1 h-px bg-line" />
        {member?.role !== 'guest' && (
          <Link href="/dashboard" onClick={pop.close} className="block">
            <MenuItem icon={Contact}>Open Mustard CRM</MenuItem>
          </Link>
        )}
      </Popover>
    </>
  );
}

function Section({
  label,
  icon,
  collapsed,
  onToggle,
  onAdd,
  onAddDatabase,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  onAdd?: () => void;
  onAddDatabase?: () => void;
  children: React.ReactNode;
}) {
  const pop = usePopover();
  return (
    <div className="mb-4 last:mb-0">
      <div className="group flex h-7 items-center gap-1 pl-2 pr-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle hover:text-fg-muted"
        >
          {typeof icon === 'string' ? <span className="text-xs normal-case">{icon}</span> : icon}
          <span className="truncate">{label}</span>
          <ChevronDown className={`h-3 w-3 opacity-0 transition group-hover:opacity-100 ${collapsed ? '-rotate-90' : ''}`} />
        </button>
        {onAdd && (
          <button
            type="button"
            aria-label={`New in ${label}`}
            onClick={pop.toggle}
            className="flex h-5 w-5 items-center justify-center rounded text-fg-subtle opacity-60 hover:bg-surface-3 hover:text-fg group-hover:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {!collapsed && children}
      <Popover open={pop.open} anchor={pop.anchor} onClose={pop.close} width={200} align="end">
        <MenuItem icon={Plus} onClick={() => { pop.close(); onAdd?.(); }}>
          New page
        </MenuItem>
        <MenuItem icon={Table2} onClick={() => { pop.close(); onAddDatabase?.(); }}>
          New database
        </MenuItem>
      </Popover>
    </div>
  );
}
