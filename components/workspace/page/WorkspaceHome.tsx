'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Clock, FilePlus2, LayoutTemplate, Search, Star, Table2, Users } from 'lucide-react';
import { TemplateGallery } from '@/components/workspace/templates/TemplateGallery';
import { PageIcon } from '@/components/workspace/PageIcon';
import { MyTasks } from './MyTasks';
import { UpcomingEvents } from '@/components/workspace/integrations/UpcomingEvents';
import { createAndOpen } from '@/lib/workspace/client/actions';
import { useRecents } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref, privateRoots, teamspaceRoots } from '@/lib/workspace/client/tree';
import { APP_NAME } from '@/lib/workspace/shared/config';
import { bySortKey, keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Page } from '@/lib/workspace/shared/types';

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Workspace home: recently visited, favorites, teamspaces and quick actions. */
export function WorkspaceHome() {
  const router = useRouter();
  const { workspace, member, pages, favorites, teamspaces } = useWorkspaceStore();
  const recents = useRecents(12);
  const uid = member?.uid || '';
  const [templatesOpen, setTemplatesOpen] = useState(false);

  useEffect(() => {
    document.title = `Home · ${APP_NAME}`;
  }, []);

  const recentPages = useMemo(
    () => recents.map((r) => pages[r.pageId]).filter((p): p is Page => !!p && !p.deletedAt),
    [recents, pages]
  );
  const favoritePages = useMemo(
    () => [...favorites].sort(bySortKey).map((f) => pages[f.pageId]).filter((p): p is Page => !!p && !p.deletedAt && !p.archivedAt),
    [favorites, pages]
  );

  if (!workspace) return null;
  const firstName = (member?.displayName || '').split(' ')[0];

  const newPrivate = (kind: 'page' | 'database') =>
    void createAndOpen((h) => router.push(h), { type: 'private' }, { kind, sortKey: keyAfter(lastKey(privateRoots(pages, uid))) });

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-8 lg:py-14">
      <h1 className="font-display text-3xl font-bold tracking-tight text-fg">
        {greeting()}
        {firstName ? `, ${firstName}` : ''}
      </h1>
      <p className="mt-1 text-sm text-fg-muted">{workspace.name} — docs, wikis and project databases for the team.</p>

      <div className="mt-6 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" onClick={() => newPrivate('page')}>
          <FilePlus2 className="h-4 w-4" /> New page
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => newPrivate('database')}>
          <Table2 className="h-4 w-4" /> New database
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setTemplatesOpen(true)}>
          <LayoutTemplate className="h-4 w-4" /> Templates
        </button>
        <TemplateGallery open={templatesOpen} onClose={() => setTemplatesOpen(false)} />
        <button type="button" className="btn btn-secondary" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true }))}>
          <Search className="h-4 w-4" /> Search <span className="kbd ml-1">⌘K</span>
        </button>
      </div>

      <MyTasks />
      {member?.role !== 'guest' && <UpcomingEvents />}

      <Section icon={Clock} title="Recently visited">
        {recentPages.length === 0 ? (
          <p className="text-sm text-fg-subtle">Pages you open will show up here.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {recentPages.map((p) => (
              <Link key={p.id} href={pageHref(workspace.id, p.id)} className="card group flex h-28 flex-col justify-between p-3 transition-colors hover:border-line-strong">
                <PageIcon icon={p.icon} size={22} isDatabase={p.isDatabaseContainer} />
                <span>
                  <span className="line-clamp-2 text-sm font-medium text-fg">{p.title || 'Untitled'}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-fg-subtle">{p.plainTextPreview || ' '}</span>
                </span>
              </Link>
            ))}
          </div>
        )}
      </Section>

      {favoritePages.length > 0 && (
        <Section icon={Star} title="Favorites">
          <PageList pages={favoritePages} workspaceId={workspace.id} />
        </Section>
      )}

      {teamspaces.length > 0 && (
        <Section icon={Users} title="Teamspaces">
          <div className="grid gap-3 sm:grid-cols-2">
            {[...teamspaces].sort(bySortKey).map((t) => {
              const roots = teamspaceRoots(pages, t.id);
              return (
                <div key={t.id} className="card p-4">
                  <p className="flex items-center gap-2 text-sm font-semibold text-fg">
                    <span aria-hidden>{t.icon || '🏢'}</span> {t.name}
                  </p>
                  {t.description && <p className="mt-1 text-[13px] text-fg-muted">{t.description}</p>}
                  <div className="mt-3">
                    {roots.length ? <PageList pages={roots.slice(0, 6)} workspaceId={workspace.id} /> : <p className="text-[13px] text-fg-subtle">No pages yet. Add one from the sidebar.</p>}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>
      )}
    </div>
  );
}

function Section({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-3 flex items-center gap-2 text-[12px] font-medium uppercase tracking-wider text-fg-subtle">
        <Icon className="h-3.5 w-3.5" /> {title}
      </h2>
      {children}
    </section>
  );
}

function PageList({ pages, workspaceId }: { pages: Page[]; workspaceId: string }) {
  return (
    <ul className="space-y-0.5">
      {pages.map((p) => (
        <li key={p.id}>
          <Link href={pageHref(workspaceId, p.id)} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg">
            <PageIcon icon={p.icon} size={15} isDatabase={p.isDatabaseContainer} />
            <span className="truncate">{p.title || 'Untitled'}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
