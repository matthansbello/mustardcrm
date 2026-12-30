'use client';

import { ExportToDriveItems } from '@/components/workspace/integrations/ExportToDrive';
import { SendAsEmailButton } from '@/components/workspace/integrations/SendAsEmailButton';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  CloudOff,
  Copy,
  CornerUpRight,
  BarChart3,
  FileDown,
  History,
  Link2,
  MessageSquare,
  Loader2,
  Lock,
  MoreHorizontal,
  RotateCcw,
  Star,
  Trash2,
  Unlock,
} from 'lucide-react';
import { DatabaseView } from '@/components/workspace/database/DatabaseView';
import { RowProperties, TitleField } from '@/components/workspace/database/RowPeek';
import { useDatabaseData } from '@/components/workspace/database/useDatabaseData';
import type { WorkspaceEditor } from '@/components/workspace/editor/schema';
import { PageEditor } from '@/components/workspace/editor/PageEditor';
import { PageIcon } from '@/components/workspace/PageIcon';
import { MenuItem, MenuSeparator, Popover } from '@/components/workspace/ui/Popover';
import { copyPageLink, duplicateAndOpen, toggleFavorite, trashWithUndo } from '@/lib/workspace/client/actions';
import { wsApi } from '@/lib/workspace/client/api';
import type { SyncStatus } from '@/lib/workspace/client/contentSync';
import { recordVisit, updateDatabase, updatePage, useDatabase, usePageAccess, usePageDoc } from '@/lib/workspace/client/hooks';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { breadcrumb, pageHref } from '@/lib/workspace/client/tree';
import { relativeTime } from '@/lib/workspace/client/format';
import { APP_NAME } from '@/lib/workspace/shared/config';
import type { Page } from '@/lib/workspace/shared/types';
import { usePageStats } from '@/lib/workspace/client/collabHooks';
import { setPresencePage } from '@/lib/workspace/client/presence';
import { PageHero } from './IconCover';
import { PageSidePanel, type SidePanelTab } from './PageSidePanel';
import { PresenceAvatars } from './PresenceAvatars';
import { MoveDialog } from './MoveDialog';
import { ShareDialog } from './ShareDialog';

const STATUS_LABEL: Record<SyncStatus, string> = {
  loading: 'Loading…',
  saved: 'Saved',
  saving: 'Saving…',
  unsaved: 'Unsaved changes',
  offline: 'Offline — changes kept on this device',
  error: 'Not saved',
  readonly: 'View only',
};

export function PageView({ pageId }: { pageId: string }) {
  const { data: page, loading, error } = usePageDoc(pageId);
  const workspace = useWorkspaceStore((s) => s.workspace);

  useEffect(() => {
    if (page && workspace && !page.deletedAt) {
      recordVisit(workspace.id, page.id);
      void wsApi.pageAction(page.id, { action: 'view' }).catch(() => undefined);
    }
  }, [page?.id, workspace, page?.deletedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPresencePage(pageId);
    return () => setPresencePage(null);
  }, [pageId]);

  useEffect(() => {
    if (page) document.title = `${page.title || 'Untitled'} · ${APP_NAME}`;
  }, [page?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) {
    return (
      <div className="flex h-[60vh] items-center justify-center text-fg-subtle">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (error || !page) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="font-display text-xl font-semibold text-fg">This page isn’t available</h1>
        <p className="mt-2 text-sm text-fg-muted">It may have been deleted, or you don’t have access. Ask its owner to share it with you.</p>
        {workspace && (
          <Link href={`/w/${workspace.id}`} className="btn btn-secondary mt-6">
            Go to Home
          </Link>
        )}
      </div>
    );
  }
  return <LoadedPage page={page} />;
}

function LoadedPage({ page }: { page: Page }) {
  const router = useRouter();
  const workspace = useWorkspaceStore((s) => s.workspace)!;
  const pages = useWorkspaceStore((s) => s.pages);
  const isGuest = useWorkspaceStore((s) => s.member?.role === 'guest');
  const members = useWorkspaceStore((s) => s.members);
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const isFavorite = useWorkspaceStore((s) => s.favorites.some((f) => f.pageId === page.id));
  const access = usePageAccess(page);

  const [status, setStatus] = useState<SyncStatus>('loading');
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [editor, setEditor] = useState<WorkspaceEditor | null>(null);
  const searchParams = useSearchParams();
  const [panel, setPanel] = useState<SidePanelTab | null>(() => (searchParams.get('comment') ? 'comments' : null));
  const [threadsEl, setThreadsEl] = useState<HTMLDivElement | null>(null);
  const [commentsFilter, setCommentsFilter] = useState<'open' | 'resolved'>('open');
  const togglePanel = (t: SidePanelTab) => setPanel((p) => (p === t ? null : t));
  const rowDatabase = useDatabase(page.databaseId || null).data;
  const propertyNames = useMemo(
    () => Object.fromEntries(Object.values(rowDatabase?.properties || {}).map((p) => [p.id, p.name])),
    [rowDatabase]
  );

  // ⌘⇧C toggles comments.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setPanel((p) => (p === 'comments' ? null : 'comments'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const isRow = !!page.databaseId;
  const isContainer = page.isDatabaseContainer && !!page.containedDatabaseId;
  const trashed = !!page.deletedAt;
  const archived = !!page.archivedAt;
  const canWrite = access.canEdit && !archived;
  const editable = canWrite && !page.locked;
  const fullAccess = access.role === 'full_access' || access.isAdmin;

  const crumbs = useMemo(() => breadcrumb(pages, page), [pages, page]);
  const remoteVersion = page.lastEditedBy !== uid ? page.lastEditedAt : undefined;
  const onStatus = useCallback((s: SyncStatus) => setStatus(s), []);

  const exportMarkdown = () => {
    setMenuAnchor(null);
    if (!editor) return;
    const md = `# ${page.title || 'Untitled'}\n\n${editor.blocksToMarkdownLossy(editor.document)}`;
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(page.title || 'Untitled').replace(/[^\w.\- ]+/g, '_')}.md`;
    a.click();
    void wsApi.pageAction(page.id, { action: 'logExport', format: 'markdown' }).catch(() => undefined);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const action = async (name: 'restore' | 'purge' | 'archive' | 'unarchive', done: string) => {
    try {
      await wsApi.pageAction(page.id, { action: name });
      toast.success(done);
      if (name === 'purge') router.replace(`/w/${workspace.id}`);
    } catch (err) {
      toast.error(err);
    }
  };

  const lastEditor = selectMemberName(members, page.lastEditedBy);

  return (
    <div className="flex min-h-full">
    <div className="min-w-0 flex-1 pb-32">
      {/* Top bar */}
      <header className="sticky top-12 z-20 flex h-11 items-center gap-2 border-b border-line/60 bg-canvas/95 px-3 backdrop-blur-sm lg:top-0 lg:px-4">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-[13px] text-fg-muted">
          {crumbs.map((c) => (
            <React.Fragment key={c.id}>
              <Link href={pageHref(workspace.id, c.id)} className="hidden min-w-0 max-w-[160px] items-center gap-1 truncate rounded px-1 py-0.5 hover:bg-surface-2 hover:text-fg sm:flex">
                <PageIcon icon={c.icon} size={14} />
                <span className="truncate">{c.title}</span>
              </Link>
              <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-fg-subtle sm:block" />
            </React.Fragment>
          ))}
          <span className="flex min-w-0 items-center gap-1 px-1 text-fg">
            <PageIcon icon={page.icon} size={14} isDatabase={isContainer} />
            <span className="truncate">{page.title || 'Untitled'}</span>
            {page.locked && <Lock className="h-3 w-3 shrink-0 text-fg-subtle" aria-label="Locked" />}
          </span>
        </nav>

        {!isContainer && (
          <span className={`hidden items-center gap-1 text-[12px] sm:flex ${status === 'error' ? 'text-rose-300' : status === 'offline' || status === 'unsaved' ? 'text-amber-300' : 'text-fg-subtle'}`} aria-live="polite">
            {status === 'offline' && <CloudOff className="h-3.5 w-3.5" />}
            {status === 'saving' && <Loader2 className="h-3 w-3 animate-spin" />}
            {STATUS_LABEL[status]}
          </span>
        )}
        <span className="hidden text-[12px] text-fg-subtle md:inline">Edited {relativeTime(page.lastEditedAt)}</span>
        <PresenceAvatars pageId={page.id} />
        {!trashed && (
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShareOpen(true)}>
              Share
            </button>
            <button type="button" aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={isFavorite} className="btn btn-ghost btn-icon btn-sm" onClick={() => void toggleFavorite(page)}>
              <Star className={`h-4 w-4 ${isFavorite ? 'fill-amber-300 text-amber-300' : ''}`} />
            </button>
          </>
        )}
        <button type="button" aria-label="Comments" aria-pressed={panel === 'comments'} title="Comments (⌘⇧C)" className={`btn btn-ghost btn-icon btn-sm ${panel === 'comments' ? 'bg-surface-2' : ''}`} onClick={() => togglePanel('comments')}>
          <MessageSquare className="h-4 w-4" />
        </button>
        {!isContainer && (
          <button type="button" aria-label="Updates and history" aria-pressed={panel === 'history' || panel === 'updates'} className={`btn btn-ghost btn-icon btn-sm hidden sm:inline-flex ${panel === 'history' || panel === 'updates' ? 'bg-surface-2' : ''}`} onClick={() => togglePanel('updates')}>
            <History className="h-4 w-4" />
          </button>
        )}
        <button type="button" aria-label="Page options" className="btn btn-ghost btn-icon btn-sm" onClick={(e) => setMenuAnchor(e.currentTarget)}>
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </header>

      {trashed && (
        <div className="flex flex-wrap items-center justify-center gap-3 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
          This page is in the trash.
          {access.canEdit || fullAccess ? (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void action('restore', 'Page restored.')}>
                <RotateCcw className="h-3.5 w-3.5" /> Restore
              </button>
              {fullAccess && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-rose-200"
                  onClick={() => window.confirm('Delete this page forever? This can’t be undone.') && void action('purge', 'Page deleted forever.')}
                >
                  Delete forever
                </button>
              )}
            </>
          ) : null}
        </div>
      )}
      {archived && !trashed && (
        <div className="flex flex-wrap items-center justify-center gap-3 bg-surface-2 px-4 py-2.5 text-sm text-fg-muted">
          This page is archived and read-only.
          {access.canEdit && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void action('unarchive', 'Page restored from the archive.')}>
              <ArchiveRestore className="h-3.5 w-3.5" /> Unarchive
            </button>
          )}
        </div>
      )}
      {page.locked && !trashed && canWrite && (
        <div className="flex items-center justify-center gap-3 bg-surface px-4 py-2 text-[13px] text-fg-muted">
          <Lock className="h-3.5 w-3.5" /> This page is locked to prevent accidental edits.
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updatePage(page.id, { locked: false }).catch((err) => toast.error(err))}>
            Unlock
          </button>
        </div>
      )}

      <PageHero page={page} editable={editable} />

      <div className="ws-page-column">
        <TitleField
          page={page}
          editable={editable}
          placeholder={isContainer ? 'Untitled database' : 'Untitled'}
          className="font-display text-[2.25rem] font-bold leading-tight text-fg sm:text-[2.5rem]"
          onCommit={(t) => {
            if (isContainer && page.containedDatabaseId) void updateDatabase(page.containedDatabaseId, { title: t }).catch(() => undefined);
          }}
        />
        {isRow && page.databaseId && (
          <RowPropertiesSection
            page={page}
            databaseId={page.databaseId}
            editable={editable}
            canComment={access.canComment && !trashed}
            onCommented={() => setPanel('comments')}
          />
        )}
      </div>

      {isContainer ? (
        <div className="ws-database-column mt-6">
          <DatabaseView databaseId={page.containedDatabaseId!} />
        </div>
      ) : (
        <div className="ws-editor-column mt-2">
          <PageEditor
            key={page.id}
            pageId={page.id}
            workspaceId={workspace.id}
            editable={editable}
            remoteVersion={remoteVersion}
            onStatus={onStatus}
            onEditor={setEditor}
            canComment={access.canComment && !trashed}
            commentsSidebarEl={panel === 'comments' ? threadsEl : null}
            commentsFilter={commentsFilter}
          />
        </div>
      )}

      <div className="ws-page-column">
        <Backlinks pageId={page.id} workspaceId={workspace.id} />
        <p className="mt-10 text-[12px] text-fg-subtle">
          Last edited by {lastEditor} · {relativeTime(page.lastEditedAt)}
        </p>
      </div>

      {/* Menus & dialogs */}
      <Popover open={!!menuAnchor} anchor={menuAnchor} onClose={() => setMenuAnchor(null)} align="end" width={240}>
        <MenuItem icon={Star} onClick={() => { setMenuAnchor(null); void toggleFavorite(page); }}>
          {isFavorite ? 'Remove from favorites' : 'Add to favorites'}
        </MenuItem>
        <MenuItem icon={Link2} onClick={() => { setMenuAnchor(null); void copyPageLink(page); }}>
          Copy link
        </MenuItem>
        {!trashed && canWrite && (
          <>
            <MenuItem icon={Copy} onClick={() => { setMenuAnchor(null); void duplicateAndOpen((h) => router.push(h), page); }}>
              Duplicate
            </MenuItem>
            {!isRow && (
              <MenuItem icon={CornerUpRight} onClick={() => { setMenuAnchor(null); setMoveOpen(true); }}>
                Move to…
              </MenuItem>
            )}
            <MenuItem
              icon={page.locked ? Unlock : Lock}
              onClick={() => {
                setMenuAnchor(null);
                void updatePage(page.id, { locked: !page.locked }).catch((err) => toast.error(err));
              }}
            >
              {page.locked ? 'Unlock page' : 'Lock page'}
            </MenuItem>
          </>
        )}
        {!isContainer && (
          <MenuItem icon={FileDown} disabled={!editor} onClick={exportMarkdown}>
            Export as Markdown
          </MenuItem>
        )}
        {!isContainer && !isGuest && (
          <>
            <ExportToDriveItems pageId={page.id} onDone={() => setMenuAnchor(null)} />
            <SendAsEmailButton pageId={page.id} title={page.title} variant="menu" />
          </>
        )}
        {!isContainer && (
          <MenuItem icon={History} onClick={() => { setMenuAnchor(null); setPanel('history'); }}>
            Version history
          </MenuItem>
        )}
        <PageStatsLine pageId={page.id} />
        {!trashed && access.canEdit && (
          <>
            <MenuSeparator />
            {!isRow && (
              <MenuItem icon={archived ? ArchiveRestore : Archive} onClick={() => { setMenuAnchor(null); void action(archived ? 'unarchive' : 'archive', archived ? 'Page unarchived.' : 'Page archived.'); }}>
                {archived ? 'Unarchive' : 'Archive'}
              </MenuItem>
            )}
            <MenuItem icon={Trash2} danger onClick={() => { setMenuAnchor(null); void trashWithUndo(page); }}>
              Move to trash
            </MenuItem>
          </>
        )}
      </Popover>

      <ShareDialog page={page} open={shareOpen} onClose={() => setShareOpen(false)} canManage={fullAccess} />
      {moveOpen && <MoveDialog page={page} open={moveOpen} onClose={() => setMoveOpen(false)} />}
    </div>
    {panel && (
      <PageSidePanel
        page={page}
        tab={panel}
        onTab={setPanel}
        onClose={() => setPanel(null)}
        canComment={access.canComment}
        canEdit={canWrite}
        editor={editor}
        onThreadsEl={setThreadsEl}
        commentsFilter={commentsFilter}
        onCommentsFilter={setCommentsFilter}
        propertyNames={propertyNames}
        hasEditor={!isContainer}
      />
    )}
    </div>
  );
}

/** Views and unique viewers, shown at the bottom of the page menu. */
function PageStatsLine({ pageId }: { pageId: string }) {
  const stats = usePageStats(pageId);
  if (!stats) return null;
  return (
    <>
      <MenuSeparator />
      <div className="flex items-center gap-2 px-2.5 py-1.5 text-[12px] text-fg-subtle">
        <BarChart3 className="h-3.5 w-3.5" />
        {stats.views} view{stats.views === 1 ? '' : 's'} · {stats.uniqueViewers} {stats.uniqueViewers === 1 ? 'person' : 'people'}
      </div>
    </>
  );
}

function RowPropertiesSection({
  page,
  databaseId,
  editable,
  canComment,
  onCommented,
}: {
  page: Page;
  databaseId: string;
  editable: boolean;
  canComment: boolean;
  onCommented: () => void;
}) {
  const { database, container, ctx } = useDatabaseData(databaseId);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  if (!database) return null;
  return (
    <div className="mt-3 border-b border-line pb-4">
      {container && (
        <Link href={pageHref(workspaceId, container.id)} className="mb-2 inline-flex items-center gap-1.5 text-[12px] text-fg-subtle hover:text-fg">
          <PageIcon icon={container.icon} size={13} isDatabase /> {database.title || container.title || 'Untitled database'}
        </Link>
      )}
      <RowProperties page={page} database={database} ctx={ctx} editable={editable} canComment={canComment} onCommented={onCommented} />
    </div>
  );
}

function Backlinks({ pageId, workspaceId }: { pageId: string; workspaceId: string }) {
  const [links, setLinks] = useState<{ id: string; title: string; icon: Page['icon'] }[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    wsApi
      .backlinks(pageId)
      .then((r) => alive && setLinks(r.pages))
      .catch(() => alive && setLinks([]));
    return () => {
      alive = false;
    };
  }, [pageId]);
  if (!links?.length) return null;
  return (
    <div className="mt-10 border-t border-line pt-4">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex items-center gap-1 text-[13px] text-fg-muted hover:text-fg">
        <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
        {links.length} backlink{links.length === 1 ? '' : 's'}
      </button>
      {open && (
        <ul className="mt-2 space-y-0.5">
          {links.map((l) => (
            <li key={l.id}>
              <Link href={pageHref(workspaceId, l.id)} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg">
                <PageIcon icon={l.icon} size={15} />
                <span className="truncate">{l.title || 'Untitled'}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
