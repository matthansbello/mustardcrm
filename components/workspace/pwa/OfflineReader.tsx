'use client';
/**
 * Offline reader (/w/offline): the signed-in person's saved copies of recently opened
 * pages, read-only, with an "Offline — showing saved copy" banner. Works without the
 * network: Firebase Auth restores the signed-in user from the browser, and the copies come
 * from IndexedDB (lib/workspace/client/offline.ts), keyed by that uid.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CloudOff, FileText, RefreshCw, Table2, Wifi } from 'lucide-react';
import { auth } from '@/lib/firebase/client';
import { getOfflinePage, listOfflinePages, sanitizeOfflineHtml } from '@/lib/workspace/client/offline';
import type { OfflinePageEntry } from '@/lib/workspace/shared/offline/policy';
import './offline.css';

function savedWhen(ms: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

export function OfflineReader() {
  const [uid, setUid] = useState<string | null | undefined>(undefined);
  const [pages, setPages] = useState<OfflinePageEntry[]>([]);
  const [current, setCurrent] = useState<OfflinePageEntry | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [online, setOnline] = useState(false);

  useEffect(() => {
    setPageId(new URLSearchParams(window.location.search).get('page'));
    const onPop = () => setPageId(new URLSearchParams(window.location.search).get('page'));
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('popstate', onPop);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    let alive = true;
    void auth.authStateReady().then(() => alive && setUid(auth.currentUser?.uid ?? null));
    const off = auth.onAuthStateChanged((u) => alive && setUid(u?.uid ?? null));
    return () => {
      alive = false;
      off();
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  useEffect(() => {
    if (!uid) {
      setPages([]);
      setCurrent(null);
      return;
    }
    void listOfflinePages(uid).then(setPages).catch(() => setPages([]));
  }, [uid]);

  useEffect(() => {
    if (!uid || !pageId) return setCurrent(null);
    void getOfflinePage(uid, pageId).then((e) => setCurrent(e || null)).catch(() => setCurrent(null));
  }, [uid, pageId]);

  const html = useMemo(() => (current?.html ? sanitizeOfflineHtml(current.html) : ''), [current]);

  const open = (id: string | null) => {
    const url = id ? `/w/offline?page=${encodeURIComponent(id)}` : '/w/offline';
    window.history.pushState(null, '', url);
    setPageId(id);
    window.scrollTo(0, 0);
  };

  const liveHref = current ? `/w/${current.workspaceId}/p/${current.pageId}` : '/workspace';

  return (
    <div className="min-h-screen bg-canvas text-fg">
      <a href="#offline-main" className="skip-link">
        Skip to content
      </a>
      <div role="status" className="sticky top-0 z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-100">
        {online ? (
          <>
            <Wifi className="h-4 w-4" aria-hidden /> You’re back online.
            <a href={liveHref} className="btn btn-secondary btn-sm">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Open the live page
            </a>
          </>
        ) : (
          <>
            <CloudOff className="h-4 w-4" aria-hidden /> Offline — showing saved copy{current ? ` from ${savedWhen(current.savedAt)}` : 's'}. Changes can’t be made until you’re back online.
          </>
        )}
      </div>

      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 md:flex-row">
        <nav aria-label="Saved pages" className="md:w-60 md:shrink-0">
          <h2 className="mb-2 px-2 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Saved on this device</h2>
          {uid === undefined ? null : !uid ? (
            <p className="px-2 text-sm text-fg-muted">Sign in when you’re back online to read saved pages.</p>
          ) : pages.length === 0 ? (
            <p className="px-2 text-sm text-fg-muted">No saved pages yet. Pages you open while online are kept here (the last 20).</p>
          ) : (
            <ul className="space-y-0.5">
              {pages.map((p) => (
                <li key={p.key}>
                  <a
                    href={`/w/offline?page=${encodeURIComponent(p.pageId)}`}
                    aria-current={p.pageId === pageId ? 'page' : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      open(p.pageId);
                    }}
                    className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${p.pageId === pageId ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
                  >
                    <span aria-hidden className="w-4 text-center">
                      {p.emoji || (p.kind === 'database' ? <Table2 className="h-4 w-4" /> : <FileText className="h-4 w-4" />)}
                    </span>
                    <span className="truncate">{p.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </nav>

        <main id="offline-main" tabIndex={-1} className="min-w-0 flex-1">
          {current ? (
            <article>
              <h1 className="font-display text-3xl font-bold leading-tight text-fg">
                {current.emoji && <span className="mr-2" aria-hidden>{current.emoji}</span>}
                {current.title}
              </h1>
              <p className="mt-1 text-[13px] text-fg-muted">Saved {savedWhen(current.savedAt)} · read-only</p>
              {current.kind === 'database' ? (
                <p className="mt-6 text-sm text-fg-muted">Database views aren’t saved for offline reading. Open it when you’re back online.</p>
              ) : html ? (
                <div className="ws-offline-doc mt-6" dangerouslySetInnerHTML={{ __html: html }} />
              ) : (
                <p className="mt-6 text-sm text-fg-muted">This page was empty when it was saved.</p>
              )}
            </article>
          ) : (
            <div className="py-16 text-center">
              <CloudOff className="mx-auto h-8 w-8 text-fg-subtle" aria-hidden />
              <h1 className="mt-3 font-display text-xl font-semibold">{pageId ? 'This page isn’t saved on this device' : 'You’re offline'}</h1>
              <p className="mx-auto mt-2 max-w-sm text-sm text-fg-muted">
                {pageId ? 'Only pages you opened recently while online can be read offline.' : 'Pick a saved page to read it. Everything else will be back when you reconnect.'}
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
