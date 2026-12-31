'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CommentsExtension } from '@blocknote/core/comments';
import { useRouter, useSearchParams } from 'next/navigation';
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { withCollaboration } from '@blocknote/core/yjs';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/mantine/style.css';
import {
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  ThreadsSidebar,
  useCreateBlockNote,
  type DefaultReactSuggestionItem,
} from '@blocknote/react';
import { CalendarDays, FileText, Lightbulb, ListTree, Loader2, MonitorPlay, Table2, Link2 } from 'lucide-react';
import { wsApi } from '@/lib/workspace/client/api';
import { PageContentSync, type SyncStatus } from '@/lib/workspace/client/contentSync';
import { markEditing } from '@/lib/workspace/client/presence';
import { FirestoreThreadStore } from '@/lib/workspace/client/threadStore';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import { uploadPageFile } from '@/lib/workspace/client/upload';
import { YDOC_FRAGMENT } from '@/lib/workspace/shared/config';
import { workspaceSchema, type WorkspaceEditor } from './schema';
import { ButtonBlockHostContext, buttonSlashItem } from './blocks/buttonBlock';
import { driveEmbedSlashItem } from './blocks/driveEmbed';
import { tabsSlashItem } from './blocks/tabsBlock';
import { meetingNotesSlashItem } from './blocks/meetingNotesBlock';
import { MUSTARD_THEME } from './theme';
import { CommentMarkOnly } from './commentMark';
import dynamic from 'next/dynamic';
import { FormattingToolbarController } from '@blocknote/react';
import { AiFormattingToolbar, aiSlashItems } from '@/components/workspace/ai/aiEditorBridge';
import { useAiOnPage } from '@/lib/workspace/client/aiStatus';

/** AI in the editor: menu, streaming and suggestions load only when AI is on for the page. */
const AiEditorHost = dynamic(() => import('@/components/workspace/ai/AiEditorHost').then((m) => m.AiEditorHostWithParser), { ssr: false });



const CURSOR_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#f43f5e', '#06b6d4'];

interface Props {
  pageId: string;
  workspaceId: string;
  editable: boolean;
  /** Bumps when someone else saved (page.lastEditedAt changed by another user). */
  remoteVersion?: string;
  onStatus?: (status: SyncStatus, error: string | null) => void;
  /** Receives the editor once mounted (e.g. for Markdown export); null on unmount. */
  onEditor?: (editor: WorkspaceEditor | null) => void;
  /** Comment on text (inline comments). Editors can always comment. */
  canComment?: boolean;
  /** Where to render the comments sidebar (inline threads), when open. */
  commentsSidebarEl?: HTMLElement | null;
  commentsFilter?: 'open' | 'resolved' | 'all';
  /** Receives the page's Yjs sync once loaded (version restore writes into its document). */
  onSync?: (sync: PageContentSync | null) => void;
}

/** Loads the page's Yjs document, then mounts the editor bound to it. */
export function PageEditor(props: Props) {
  const [sync, setSync] = useState<PageContentSync | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pageId, editable, onStatus, onSync } = props;

  useEffect(() => {
    let alive = true;
    const s = new PageContentSync(pageId, editable);
    const off = s.onStatus((st) => onStatus?.(st, s.error));
    s.load()
      .then(() => {
        if (alive) {
          setSync(s);
          onSync?.(s);
          onStatus?.(s.status, s.error);
        }
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : 'Could not load this page.'));
    return () => {
      alive = false;
      off();
      void s.destroy();
      setSync(null);
      onSync?.(null);
    };
    // Re-create when edit rights change so the sync knows whether to push.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, editable]);

  // Someone else saved: pull their changes (Phase 2 replaces this with a WebSocket).
  useEffect(() => {
    if (sync && props.remoteVersion) void sync.refresh();
  }, [sync, props.remoteVersion]);

  if (error) return <div className="alert alert-error">{error}</div>;
  if (!sync) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-fg-subtle">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }
  return <BoundEditor {...props} sync={sync} />;
}

function BoundEditor({ pageId, workspaceId, editable, sync, onEditor, canComment, commentsSidebarEl, commentsFilter }: Props & { sync: PageContentSync }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const member = useWorkspaceStore((s) => s.member);
  const user = useMemo(
    () => ({
      name: member?.displayName || 'Someone',
      color: CURSOR_COLORS[(member?.uid || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % CURSOR_COLORS.length],
    }),
    [member?.displayName, member?.uid]
  );

  const commenting = !!(canComment || editable) && !!member;
  // One thread store per page; editors may delete any thread, commenters only their own comments.
  const threadStore = useMemo(
    () => (commenting && member ? new FirestoreThreadStore(pageId, member.uid, editable ? 'editor' : 'comment') : null),
    [commenting, member?.uid, pageId, editable] // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => threadStore?.destroy(), [threadStore]);

  const editor = useCreateBlockNote(
    withCollaboration({
      schema: workspaceSchema,
      extensions: threadStore
        ? [
            CommentsExtension({
              threadStore,
              resolveUsers: async (ids: string[]) => {
                const members = useWorkspaceStore.getState().members;
                return ids.map((id) => {
                  const m = members.find((x) => x.uid === id);
                  return { id, username: m?.displayName || m?.email || 'Former member', avatarUrl: m?.photoURL || '' };
                });
              },
            }),
          ]
        : [CommentMarkOnly],
      collaboration: {
        fragment: sync.doc.getXmlFragment(YDOC_FRAGMENT),
        user,
        provider: { awareness: sync.awareness },
        showCursorLabels: 'activity',
      },
      uploadFile: async (file: File) => (await uploadPageFile(workspaceId, pageId, file)).url,
      tables: { splitCells: true, cellBackgroundColor: true, cellTextColor: true, headers: true },
      placeholders: { default: "Type '/' for commands, '@' to mention" },
    }),
    [sync, threadStore]
  ) as unknown as WorkspaceEditor;

  // ?comment=<threadId>: open that inline thread.
  const commentParam = searchParams.get('comment');
  useEffect(() => {
    if (!commentParam || !threadStore) return;
    const t = setTimeout(() => {
      // The extension is registered above; its typed accessor needs the factory.
      const ext = editor.getExtension(CommentsExtension as never) as { selectThread?: (id: string, scroll?: boolean) => void } | undefined;
      ext?.selectThread?.(commentParam, true);
    }, 600);
    return () => clearTimeout(t);
  }, [commentParam, threadStore, editor]);

  useEffect(() => {
    onEditor?.(editor);
    return () => onEditor?.(null);
  }, [editor, onEditor]);

  // ?block=<id>: scroll to the block and flash it.
  const blockParam = searchParams.get('block');
  useEffect(() => {
    if (!blockParam) return;
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`.bn-block[data-id="${CSS.escape(blockParam)}"]`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ws-block-flash');
      setTimeout(() => el.classList.remove('ws-block-flash'), 2400);
    }, 300);
    return () => clearTimeout(t);
  }, [blockParam]);

  const aiOn = useAiOnPage(pageId) && editable;
  const slashItems = async (query: string) =>
    filterSuggestionItems([...(aiOn ? [...aiSlashItems(editor, { pageId }), meetingNotesSlashItem(editor)] : []), ...customSlashItems(editor, { pageId, workspaceId, navigate: router.push }), ...getDefaultReactSlashMenuItems(editor)], query);
  const mentionItems = async (query: string) => mentionSuggestions(editor, query);

  return (
    <ButtonBlockHostContext.Provider value={pageId}>
    <BlockNoteView
      editor={editor}
      editable={editable}
      theme={MUSTARD_THEME}
      slashMenu={false}
      formattingToolbar={false}
      className="ws-editor"
      // Keystrokes, not onChange: remote edits also fire onChange.
      onKeyDown={() => {
        if (editable) markEditing(pageId);
      }}
    >
      <SuggestionMenuController triggerCharacter="/" getItems={slashItems} />
      <SuggestionMenuController triggerCharacter="@" getItems={mentionItems} />
      <FormattingToolbarController formattingToolbar={aiOn ? AiFormattingToolbar : undefined} />
      {aiOn && <AiEditorHost editor={editor} pageId={pageId} />}
      {threadStore && commentsSidebarEl && createPortal(<ThreadsSidebar filter={commentsFilter || 'open'} sort="position" />, commentsSidebarEl)}
    </BlockNoteView>
    </ButtonBlockHostContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Slash menu: workspace blocks
// ---------------------------------------------------------------------------

function customSlashItems(
  editor: WorkspaceEditor,
  ctx: { pageId: string; workspaceId: string; navigate: (href: string) => void }
): DefaultReactSuggestionItem[] {
  const group = 'Workspace';
  // Custom block types aren't in the helper's default-schema typing.
  const insert = (block: { type: string; props?: Record<string, unknown> }) => insertOrUpdateBlockForSlashMenu(editor as never, block as never);
  return [
    {
      title: 'Page',
      subtext: 'Create a sub-page inside this page',
      aliases: ['page', 'subpage', 'new page'],
      group,
      icon: <FileText className="h-[18px] w-[18px]" />,
      onItemClick: async () => {
        try {
          const { page } = await wsApi.createPage({ parent: { type: 'page', id: ctx.pageId }, kind: 'page' });
          if (!page) return;
          useWorkspaceStore.getState().upsertPage(page);
          insert({ type: 'pageLink', props: { pageId: page.id } });
          ctx.navigate(pageHref(ctx.workspaceId, page.id));
        } catch (err) {
          toast.error(err, 'Could not create the page.');
        }
      },
    },
    {
      title: 'Link to page',
      subtext: 'Link to an existing page',
      aliases: ['link', 'mention page'],
      group,
      icon: <Link2 className="h-[18px] w-[18px]" />,
      onItemClick: () => {
        // Opens the @ menu, which lists pages.
        editor.insertInlineContent(['@']);
      },
    },
    {
      title: 'Database – inline',
      subtext: 'A table, board or list inside this page',
      aliases: ['database', 'table view', 'board', 'kanban', 'db'],
      group,
      icon: <Table2 className="h-[18px] w-[18px]" />,
      onItemClick: async () => {
        try {
          const { database } = await wsApi.createPage({ parent: { type: 'page', id: ctx.pageId }, kind: 'database', inline: true, title: 'Untitled database' });
          if (database) insert({ type: 'database', props: { databaseId: database.id } });
        } catch (err) {
          toast.error(err, 'Could not create the database.');
        }
      },
    },
    buttonSlashItem(editor, group),
    driveEmbedSlashItem(editor, group),
    tabsSlashItem(editor, group),
    ...linkedDatabaseItems(insert),
    {
      title: 'Callout',
      subtext: 'Make writing stand out',
      aliases: ['callout', 'note', 'tip', 'info'],
      group,
      icon: <Lightbulb className="h-[18px] w-[18px]" />,
      onItemClick: () => insert({ type: 'callout' }),
    },
    {
      title: 'Embed',
      subtext: 'YouTube, Figma, Loom, Google Maps / Docs, Vimeo',
      aliases: ['embed', 'iframe', 'youtube', 'figma', 'loom', 'video', 'map'],
      group,
      icon: <MonitorPlay className="h-[18px] w-[18px]" />,
      onItemClick: () => insert({ type: 'embed' }),
    },
    {
      title: 'Table of contents',
      subtext: 'Outline of this page’s headings',
      aliases: ['toc', 'contents', 'outline'],
      group,
      icon: <ListTree className="h-[18px] w-[18px]" />,
      onItemClick: () => insert({ type: 'toc' }),
    },
  ];
}

/** "Linked view of <database>" for every full-page database the user can see. */
function linkedDatabaseItems(insert: (block: { type: string; props?: Record<string, unknown> }) => unknown): DefaultReactSuggestionItem[] {
  const { pages } = useWorkspaceStore.getState();
  return Object.values(pages)
    .filter((p) => p.isDatabaseContainer && p.containedDatabaseId && !p.deletedAt && !p.workspaceTemplateId)
    .slice(0, 30)
    .map((p) => ({
      title: `Linked view: ${p.title || 'Untitled'}`,
      subtext: 'Show an existing database here',
      aliases: ['linked', 'linked view', 'database', p.title.toLowerCase()],
      group: 'Linked databases',
      icon: <Table2 className="h-[18px] w-[18px]" />,
      onItemClick: () => insert({ type: 'database', props: { databaseId: p.containedDatabaseId } }),
    }));
}

// ---------------------------------------------------------------------------
// @ menu: people, pages, dates
// ---------------------------------------------------------------------------

function isoDay(offset: number) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function mentionSuggestions(editor: WorkspaceEditor, query: string): DefaultReactSuggestionItem[] {
  const { members, pages } = useWorkspaceStore.getState();
  const q = query.toLowerCase();
  const insert = (kind: 'user' | 'page' | 'date', id: string, label: string) =>
    editor.insertInlineContent([{ type: 'mention', props: { kind, id, label } } as never, ' ']);

  const people = members
    .filter((m) => m.status === 'active' && (m.displayName.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)))
    .slice(0, 6)
    .map<DefaultReactSuggestionItem>((m) => ({ title: m.displayName, subtext: m.email, group: 'People', onItemClick: () => insert('user', m.uid, m.displayName) }));

  const pageItems = Object.values(pages)
    .filter((p) => !p.deletedAt && !p.workspaceTemplateId && (p.title || 'untitled').toLowerCase().includes(q))
    .slice(0, 8)
    .map<DefaultReactSuggestionItem>((p) => ({
      title: p.title || 'Untitled',
      group: 'Pages',
      icon: <span className="text-base leading-none">{p.icon?.type === 'emoji' ? p.icon.value : '📄'}</span>,
      onItemClick: () => insert('page', p.id, p.title),
    }));

  const dates = [
    { label: 'Today', offset: 0 },
    { label: 'Tomorrow', offset: 1 },
    { label: 'Yesterday', offset: -1 },
    { label: 'Next week', offset: 7 },
  ]
    .filter((d) => !q || d.label.toLowerCase().includes(q))
    .map<DefaultReactSuggestionItem>((d) => ({
      title: d.label,
      subtext: isoDay(d.offset),
      group: 'Dates',
      icon: <CalendarDays className="h-[18px] w-[18px]" />,
      onItemClick: () => insert('date', isoDay(d.offset), d.label),
    }));

  // A typed date ("2026-03-01") mentions that exact day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(query.trim())) {
    dates.unshift({ title: query.trim(), group: 'Dates', icon: <CalendarDays className="h-[18px] w-[18px]" />, onItemClick: () => insert('date', query.trim(), query.trim()) });
  }

  return [...people, ...pageItems, ...dates];
}
