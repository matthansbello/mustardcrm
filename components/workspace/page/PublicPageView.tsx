'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { ChevronRight, Copy, FileText, Loader2 } from 'lucide-react';
import { LogoMark } from '@/components/brand/Logo';
import { PageIcon } from '@/components/workspace/PageIcon';
import { ReadOnlyDoc } from '@/components/workspace/editor/ReadOnlyDoc';
import { PublicRenderContext, type PublicRender } from '@/components/workspace/editor/schema';
import { auth } from '@/lib/firebase/client';
import { wsApi } from '@/lib/workspace/client/api';
import { relativeTime } from '@/lib/workspace/client/format';
import { APP_NAME } from '@/lib/workspace/shared/config';
import type { PageCover, PageIcon as PageIconValue } from '@/lib/workspace/shared/types';
import { coverStyle } from './cover';

interface PublicPage {
  id: string;
  rootId: string;
  title: string;
  icon: PageIconValue | null;
  cover: PageCover | null;
  lastEditedAt: string;
  allowDuplicate: boolean;
  children: { id: string; title: string; icon: PageIconValue | null }[];
  path: { id: string; title: string }[];
}

/**
 * A page published to the web. Everything shown comes from /api/share/{token}: the page,
 * its published sub-pages and its content. Databases and other workspace data never load.
 */
export function PublicPageView({ token, subPageId }: { token: string; subPageId: string | null }) {
  const router = useRouter();
  const [meta, setMeta] = useState<PublicPage | null>(null);
  const [state, setState] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [duplicating, setDuplicating] = useState(false);

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  useEffect(() => {
    let alive = true;
    setMeta(null);
    setState(null);
    setError(null);
    const q = subPageId ? `?p=${encodeURIComponent(subPageId)}` : '';
    Promise.all([
      fetch(`/api/share/${encodeURIComponent(token)}${q}`).then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'This page isn’t published, or the link has changed.' : 'Could not load this page.');
        return ((await r.json()) as { page: PublicPage }).page;
      }),
      fetch(`/api/share/${encodeURIComponent(token)}/content${q}`).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : new Uint8Array())),
    ])
      .then(([m, s]) => {
        if (!alive) return;
        setMeta(m);
        setState(s);
        document.title = `${m.title || 'Untitled'} · ${APP_NAME}`;
      })
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [token, subPageId]);

  const render = useMemo<PublicRender | null>(() => {
    if (!meta) return null;
    const known = new Map<string, string>([...meta.children.map((c) => [c.id, c.title] as const), ...meta.path.map((p) => [p.id, p.title] as const)]);
    known.set(meta.id, meta.title);
    const base = `/share/${encodeURIComponent(token)}`;
    return {
      hrefFor: (id) => (!known.has(id) ? null : id === meta.rootId ? base : `${base}?p=${encodeURIComponent(id)}`),
      titleFor: (id) => known.get(id) || null,
    };
  }, [meta, token]);

  const duplicate = async () => {
    if (!user) {
      router.push(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    setDuplicating(true);
    try {
      const { page } = await wsApi.duplicatePublic(token, subPageId);
      router.push(`/w/${page.workspaceId}/p/${page.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not duplicate this page.');
      setDuplicating(false);
    }
  };

  if (error && !meta) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <LogoMark size={32} />
        <h1 className="mt-4 font-display text-xl font-semibold text-fg">Page not available</h1>
        <p className="mt-2 text-sm text-fg-muted">{error}</p>
      </div>
    );
  }
  if (!meta || !state || !render) {
    return (
      <div className="flex h-[60vh] items-center justify-center text-fg-subtle" role="status" aria-label="Loading">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const cover = coverStyle(meta.cover);
  return (
    <PublicRenderContext.Provider value={render}>
      <header className="sticky top-0 z-20 flex h-11 items-center gap-2 border-b border-line/60 bg-canvas/95 px-4 backdrop-blur-sm">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-[13px] text-fg-muted">
          {meta.path.slice(0, -1).map((c) => (
            <React.Fragment key={c.id}>
              <Link href={render.hrefFor(c.id) || '#'} className="truncate rounded px-1 py-0.5 hover:bg-surface-2 hover:text-fg">
                {c.title || 'Untitled'}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
            </React.Fragment>
          ))}
          <span className="flex min-w-0 items-center gap-1 px-1 text-fg">
            <PageIcon icon={meta.icon} size={14} />
            <span className="truncate">{meta.title || 'Untitled'}</span>
          </span>
        </nav>
        {meta.allowDuplicate && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={duplicating} onClick={() => void duplicate()}>
            {duplicating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />} Duplicate
          </button>
        )}
      </header>

      {cover && <div className="h-[30vh] max-h-[280px] w-full" style={cover} />}
      <div className="ws-page-column pt-10">
        {meta.icon && (
          <div className={cover ? '-mt-20 mb-2' : 'mb-2'}>
            <PageIcon icon={meta.icon} size={72} />
          </div>
        )}
        <h1 className="font-display text-[2.25rem] font-bold leading-tight text-fg sm:text-[2.5rem]">{meta.title || 'Untitled'}</h1>
        <p className="mt-1 text-[12px] text-fg-subtle">Updated {relativeTime(meta.lastEditedAt)}</p>
      </div>
      <div className="ws-editor-column mt-4 pb-16">
        <ReadOnlyDoc key={meta.id} state={state} />
      </div>

      {meta.children.length > 0 && (
        <div className="ws-page-column pb-16">
          <h2 className="label">Pages inside</h2>
          <ul className="mt-1 space-y-0.5">
            {meta.children.map((c) => (
              <li key={c.id}>
                <Link href={render.hrefFor(c.id) || '#'} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg">
                  {c.icon ? <PageIcon icon={c.icon} size={16} /> : <FileText className="h-4 w-4 text-fg-subtle" />}
                  <span className="truncate">{c.title || 'Untitled'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      <footer className="flex items-center justify-center gap-2 border-t border-line py-6 text-[12px] text-fg-subtle">
        <LogoMark size={16} /> Published with {APP_NAME}
      </footer>
      {error && <p className="alert alert-error fixed bottom-4 left-1/2 -translate-x-1/2">{error}</p>}
    </PublicRenderContext.Provider>
  );
}
