'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { AlertTriangle, Loader2, Menu } from 'lucide-react';
import { LogoMark } from '@/components/brand/Logo';
import { createAndOpen } from '@/lib/workspace/client/actions';
import { usePresenceHeartbeat } from '@/lib/workspace/client/presence';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { privateRoots } from '@/lib/workspace/client/tree';
import { keyAfter, lastKey } from '@/lib/workspace/shared/sortKey';
// Code-split: loaded the first time they're opened.
import { QuickFind, ShortcutsModal } from './lazyDialogs';
import { AiDialogsHost } from './ai/AiDialogsHost';
import { AiChatPanel } from './ai/lazyAi';
import { useAiPanel } from '@/lib/workspace/client/aiPanel';
import { WorkspaceSidebar } from './sidebar/WorkspaceSidebar';
import { Toaster } from './ui/Toaster';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
};

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams<{ workspaceId?: string }>();
  const { status, error, workspace, start } = useWorkspaceStore();
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const aiPanelOpen = useAiPanel((st) => st.open);

  useEffect(() => start(), [start]);
  usePresenceHeartbeat();
  useEffect(() => setNavOpen(false), [pathname]);

  // The URL's workspace id must be the user's workspace (single-workspace deployment).
  useEffect(() => {
    if (workspace && params?.workspaceId && params.workspaceId !== workspace.id) {
      router.replace(pathname.replace(`/w/${params.workspaceId}`, `/w/${workspace.id}`));
    }
  }, [workspace, params?.workspaceId, pathname, router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFindOpen((v) => !v);
      } else if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyJ') {
        // Ask AI / workspace agent panel.
        e.preventDefault();
        useAiPanel.getState().toggle();
      } else if (mod && e.key === '\\') {
        e.preventDefault();
        setSidebarHidden((v) => !v);
      } else if (e.altKey && e.code === 'KeyN' && !isTyping(e.target)) {
        e.preventDefault();
        const s = useWorkspaceStore.getState();
        void createAndOpen((h) => router.push(h), { type: 'private' }, { sortKey: keyAfter(lastKey(privateRoots(s.pages, s.member?.uid || ''))) });
      } else if (e.key === '?' && !mod && !isTyping(e.target)) {
        e.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  if (status === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="card max-w-md p-6 text-center">
          <AlertTriangle className="mx-auto h-6 w-6 text-amber-300" />
          <h1 className="mt-3 text-lg font-semibold text-fg">Can’t open the workspace</h1>
          <p className="mt-1.5 text-sm text-fg-muted">{error}</p>
          <div className="mt-5 flex justify-center gap-2">
            <button className="btn btn-secondary" onClick={() => window.location.reload()}>Try again</button>
            <Link href="/dashboard" className="btn btn-primary">Open the CRM</Link>
          </div>
        </div>
      </div>
    );
  }

  if (status !== 'ready') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas">
        <div className="flex flex-col items-center gap-4" role="status" aria-label="Loading workspace">
          <LogoMark size={36} />
          <Loader2 className="h-4 w-4 animate-spin text-fg-subtle" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <div className={sidebarHidden ? 'lg:hidden' : ''}>
        <WorkspaceSidebar open={navOpen} onClose={() => setNavOpen(false)} onQuickFind={() => setFindOpen(true)} onShortcuts={() => setHelpOpen(true)} />
      </div>
      {navOpen && <div className="fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setNavOpen(false)} aria-hidden="true" />}

      <div className={`flex min-h-screen min-w-0 flex-col ${sidebarHidden ? '' : 'lg:pl-64'}`}>
        {/* Mobile top bar (the page header carries breadcrumbs on desktop) */}
        <div className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-line bg-canvas px-3 lg:hidden">
          <button type="button" onClick={() => setNavOpen(true)} aria-label="Open navigation" className="btn btn-ghost btn-icon btn-sm">
            <Menu className="h-4 w-4" />
          </button>
          <LogoMark size={20} />
          <span className="truncate font-display text-sm font-semibold text-fg">{workspace?.name}</span>
        </div>
        {error && <div className="alert alert-warning m-3">{error}</div>}
        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 focus:outline-none">{children}</main>
      </div>

      {findOpen && <QuickFind open onClose={() => setFindOpen(false)} />}
      <AiDialogsHost />
      {helpOpen && <ShortcutsModal open onClose={() => setHelpOpen(false)} />}
      {aiPanelOpen && <AiChatPanel />}
      <Toaster />
    </div>
  );
}
