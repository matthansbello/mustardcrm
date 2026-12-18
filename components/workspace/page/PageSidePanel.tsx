'use client';

import React, { useEffect, useMemo, useState } from 'react';
import * as Y from 'yjs';
import { yDocToBlocks } from '@blocknote/core/yjs';
import { History, Loader2, MessageSquare, RotateCcw, Sparkles, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import type { WorkspaceEditor } from '@/components/workspace/editor/schema';
import { ReadOnlyDoc } from '@/components/workspace/editor/ReadOnlyDoc';
import { wsApi } from '@/lib/workspace/client/api';
import { useActivity, usePageComments, useVersions } from '@/lib/workspace/client/collabHooks';
import { dateTime, relativeTime } from '@/lib/workspace/client/format';
import { selectMemberName, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { YDOC_FRAGMENT } from '@/lib/workspace/shared/config';
import type { Activity, Page, PageVersion } from '@/lib/workspace/shared/types';
import { Discussions } from './Discussions';

export type SidePanelTab = 'comments' | 'updates' | 'history';

interface Props {
  page: Page;
  tab: SidePanelTab;
  onTab: (t: SidePanelTab) => void;
  onClose: () => void;
  canComment: boolean;
  canEdit: boolean;
  editor: WorkspaceEditor | null;
  /** Receives the element BlockNote's inline-threads sidebar is portalled into. */
  onThreadsEl: (el: HTMLDivElement | null) => void;
  commentsFilter: 'open' | 'resolved';
  onCommentsFilter: (f: 'open' | 'resolved') => void;
  propertyNames?: Record<string, string>;
  hasEditor: boolean;
}

const TABS: { id: SidePanelTab; label: string; icon: typeof MessageSquare }[] = [
  { id: 'comments', label: 'Comments', icon: MessageSquare },
  { id: 'updates', label: 'Updates', icon: Sparkles },
  { id: 'history', label: 'History', icon: History },
];

export function PageSidePanel(props: Props) {
  const { page, tab, onTab, onClose } = props;
  return (
    <aside aria-label="Page panel" className="ws-side-panel fixed inset-y-0 right-0 z-30 flex w-full max-w-[380px] flex-col border-l border-line bg-canvas shadow-popover lg:sticky lg:top-0 lg:h-screen lg:shadow-none">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-2">
        <div role="tablist" className="flex gap-0.5">
          {TABS.filter((t) => t.id !== 'history' || props.hasEditor).map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={tab === t.id}
              onClick={() => onTab(t.id)}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] ${tab === t.id ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
            >
              <t.icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          ))}
        </div>
        <button type="button" aria-label="Close panel" className="btn btn-ghost btn-icon btn-sm ml-auto" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {tab === 'comments' && <CommentsTab {...props} />}
        {tab === 'updates' && <UpdatesFeed pageId={page.id} />}
        {tab === 'history' && <VersionHistory page={page} canEdit={props.canEdit} editor={props.editor} />}
      </div>
    </aside>
  );
}

function CommentsTab({ page, canComment, canEdit, onThreadsEl, commentsFilter, onCommentsFilter, propertyNames, hasEditor }: Props) {
  const { threads, comments, loading } = usePageComments(page.id);
  const inlineCount = threads.filter((t) => t.kind === 'inline' && t.resolved === (commentsFilter === 'resolved')).length;
  const otherCount = threads.filter((t) => t.kind !== 'inline' && t.resolved === (commentsFilter === 'resolved')).length;
  return (
    <div>
      <div className="mb-3 flex gap-1" role="radiogroup" aria-label="Show">
        {(['open', 'resolved'] as const).map((f) => (
          <button
            key={f}
            type="button"
            role="radio"
            aria-checked={commentsFilter === f}
            onClick={() => onCommentsFilter(f)}
            className={`rounded-full px-2.5 py-0.5 text-[12px] ${commentsFilter === f ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-surface-2'}`}
          >
            {f === 'open' ? 'Open' : 'Resolved'}
          </button>
        ))}
      </div>
      <Discussions
        pageId={page.id}
        threads={threads}
        comments={comments}
        canComment={canComment && !page.deletedAt}
        canModerate={canEdit}
        filter={commentsFilter}
        propertyNames={propertyNames}
      />
      {hasEditor && (
        <>
          {inlineCount > 0 && <h3 className="label mb-1 mt-5">In the page</h3>}
          {/* BlockNote's ThreadsSidebar renders here (portal from PageEditor). */}
          <div ref={onThreadsEl} className="ws-threads" />
        </>
      )}
      {!loading && !inlineCount && !otherCount && (
        <p className="mt-6 text-center text-[13px] text-fg-subtle">
          {commentsFilter === 'open' ? 'No open comments. Select text in the page and press ⌘⇧M to comment on it.' : 'No resolved comments.'}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Updates feed
// ---------------------------------------------------------------------------

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (Array.isArray(v)) return v.length ? v.map(show).join(', ') : 'empty';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function describe(a: Activity): string {
  const d = (a.diff || {}) as Record<string, unknown>;
  switch (a.kind) {
    case 'created':
      return 'created the page';
    case 'edited':
      return 'edited the page';
    case 'property_changed':
      return `changed ${show(d.name || 'a property')} from ${show(d.from)} to ${show(d.to)}`;
    case 'renamed': {
      const t = d.title as { from?: string; to?: string } | undefined;
      return `renamed the page${t?.to ? ` to “${t.to}”` : ''}`;
    }
    case 'moved':
      return 'moved the page';
    case 'commented':
      return 'commented';
    case 'shared':
      return 'changed who can access the page';
    case 'published':
      return d.enabled === false ? 'unpublished the page' : 'published the page to the web';
    case 'trashed':
      return 'moved the page to the trash';
    case 'restored':
      return 'restored the page';
    case 'version_restored':
      return 'restored an earlier version';
    default:
      return a.kind;
  }
}

function UpdatesFeed({ pageId }: { pageId: string }) {
  const items = useActivity(pageId);
  const members = useWorkspaceStore((s) => s.members);
  if (!items.length) return <p className="mt-6 text-center text-[13px] text-fg-subtle">No updates yet.</p>;
  return (
    <ol className="space-y-3">
      {items.map((a) => {
        const m = members.find((x) => x.uid === a.actorId);
        return (
          <li key={a.id} className="flex gap-2.5">
            <Avatar name={m?.displayName || (a.actorId.startsWith('automation:') ? 'Automation' : '?')} email={m?.email} src={m?.photoURL} size="sm" />
            <div className="min-w-0 text-[13px]">
              <span className="font-medium text-fg">{selectMemberName(members, a.actorId)}</span> <span className="text-fg-muted">{describe(a)}</span>
              <div className="text-[11px] text-fg-subtle" title={new Date(a.at).toLocaleString()}>
                {relativeTime(a.at)}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Version history
// ---------------------------------------------------------------------------

function VersionHistory({ page, canEdit, editor }: { page: Page; canEdit: boolean; editor: WorkspaceEditor | null }) {
  const { versions, loading } = useVersions(page.id);
  const members = useWorkspaceStore((s) => s.members);
  const [preview, setPreview] = useState<PageVersion | null>(null);
  const [saving, setSaving] = useState(false);

  const saveNow = async () => {
    setSaving(true);
    try {
      await wsApi.snapshot(page.id, window.prompt('Name this version (optional)') || undefined);
      toast.success('Version saved.');
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <p className="mb-3 text-[12px] text-fg-subtle">A version is kept every 10 minutes while the page is edited. Versions are kept for 30 days, then one a day.</p>
      {canEdit && !page.locked && (
        <button type="button" className="btn btn-secondary btn-sm mb-3 w-full" disabled={saving} onClick={() => void saveNow()}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save a version now
        </button>
      )}
      {loading ? (
        <div className="flex justify-center py-6 text-fg-subtle">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : !versions.length ? (
        <p className="mt-6 text-center text-[13px] text-fg-subtle">No versions yet.</p>
      ) : (
        <ul className="space-y-0.5">
          {versions.map((v) => (
            <li key={v.id}>
              <button type="button" onClick={() => setPreview(v)} className="flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-surface-2">
                <span className="text-[13px] text-fg">{v.label || dateTime(v.createdAt)}</span>
                <span className="text-[11px] text-fg-subtle">
                  {v.label ? `${dateTime(v.createdAt)} · ` : ''}
                  {selectMemberName(members, v.createdBy)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {preview && <VersionPreview page={page} version={preview} canRestore={canEdit && !page.locked && !!editor} editor={editor} onClose={() => setPreview(null)} />}
    </div>
  );
}

function VersionPreview({ page, version, canRestore, editor, onClose }: { page: Page; version: PageVersion; canRestore: boolean; editor: WorkspaceEditor | null; onClose: () => void }) {
  const [state, setState] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let alive = true;
    wsApi
      .getVersion(page.id, version.id)
      .then((s) => alive && setState(s))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [page.id, version.id]);

  const blocks = useMemo(() => {
    if (!state || !editor) return null;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return yDocToBlocks(editor, doc, YDOC_FRAGMENT);
  }, [state, editor]);

  const restore = async () => {
    if (!editor || !blocks) return;
    if (!window.confirm('Replace the page with this version? The current content is saved as a version first, so you can undo this.')) return;
    setRestoring(true);
    try {
      await wsApi.snapshot(page.id, 'Before restore', version.id);
      // Writing through the editor keeps the change collaborative: everyone sees it, and it can be undone.
      editor.replaceBlocks(editor.document, blocks.length ? blocks : [{ type: 'paragraph' }]);
      toast.success('Version restored.');
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="lg"
      title={version.label || `Version from ${dateTime(version.createdAt)}`}
      description={`${page.title || 'Untitled'} · saved ${relativeTime(version.createdAt)}`}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
          {canRestore && (
            <button type="button" className="btn btn-primary" disabled={!blocks || restoring} onClick={() => void restore()}>
              {restoring ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Restore this version
            </button>
          )}
        </>
      }
    >
      <div className="max-h-[60vh] overflow-y-auto rounded-lg border border-line bg-canvas py-3">
        {error ? <p className="px-4 text-sm text-rose-300">{error}</p> : state ? <ReadOnlyDoc state={state} /> : <Loader2 className="mx-auto h-5 w-5 animate-spin text-fg-subtle" />}
      </div>
    </Modal>
  );
}
