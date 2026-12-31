'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { CalendarDays, ExternalLink, FileText, ListTree, Loader2 } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import { EMBED_HOST_ALLOWLIST } from '@/lib/workspace/shared/config';

/** Database views are heavy: load them only when a page actually contains one. */
import { ButtonBlock } from './blocks/buttonBlock';
import { DriveEmbed } from './blocks/driveEmbed';
import { TabPanelBlock, TabsBlock } from './blocks/tabsBlock';
import { MeetingNotesBlock } from './blocks/meetingNotesBlock';

const DatabaseBlockView = dynamic(() => import('@/components/workspace/database/DatabaseView').then((m) => m.DatabaseView), {
  ssr: false,
  loading: () => (
    <div className="flex h-24 items-center justify-center text-fg-subtle">
      <Loader2 className="h-4 w-4 animate-spin" />
    </div>
  ),
});

/**
 * Set when rendering a page published to the web (/share/{token}). Custom blocks then use
 * only what the public API returned — never the workspace store — so a public page can't
 * reveal other pages, people or databases.
 */
export interface PublicRender {
  /** Link for a published sub-page, or null when it isn't part of the published tree. */
  hrefFor: (pageId: string) => string | null;
  titleFor: (pageId: string) => string | null;
}
export const PublicRenderContext = createContext<PublicRender | null>(null);

// ---------------------------------------------------------------------------
// Callout
// ---------------------------------------------------------------------------

export const CALLOUT_TONES = {
  default: 'bg-surface-2 border-line',
  blue: 'bg-blue-500/10 border-blue-500/25',
  green: 'bg-emerald-500/10 border-emerald-500/25',
  yellow: 'bg-amber-500/10 border-amber-500/25',
  red: 'bg-rose-500/10 border-rose-500/25',
  purple: 'bg-violet-500/10 border-violet-500/25',
} as const;
type CalloutTone = keyof typeof CALLOUT_TONES;
const CALLOUT_EMOJI = ['💡', '📌', '⚠️', '✅', '❗', '📝', '🔥', '🎯', 'ℹ️', '🚀'];

const Callout = createReactBlockSpec(
  {
    type: 'callout',
    propSchema: {
      emoji: { default: '💡' },
      tone: { default: 'default', values: Object.keys(CALLOUT_TONES) as CalloutTone[] },
    },
    content: 'inline',
  },
  {
    render: ({ block, editor, contentRef }) => {
      const tone = (block.props.tone as CalloutTone) || 'default';
      const cycle = () => {
        if (!editor.isEditable) return;
        const next = CALLOUT_EMOJI[(CALLOUT_EMOJI.indexOf(block.props.emoji) + 1) % CALLOUT_EMOJI.length];
        editor.updateBlock(block, { props: { emoji: next } });
      };
      const cycleTone = (e: React.MouseEvent) => {
        e.preventDefault();
        if (!editor.isEditable) return;
        const tones = Object.keys(CALLOUT_TONES) as CalloutTone[];
        editor.updateBlock(block, { props: { tone: tones[(tones.indexOf(tone) + 1) % tones.length] } });
      };
      return (
        <div className={`ws-callout flex w-full items-start gap-3 rounded-lg border px-4 py-3 ${CALLOUT_TONES[tone]}`}>
          <button
            type="button"
            contentEditable={false}
            onClick={cycle}
            onContextMenu={cycleTone}
            title="Click to change the icon, right-click to change the colour"
            className="mt-0.5 select-none text-lg leading-none"
          >
            {block.props.emoji}
          </button>
          <div ref={contentRef} className="min-w-0 flex-1" />
        </div>
      );
    },
  }
);

// ---------------------------------------------------------------------------
// Page link / sub-page
// ---------------------------------------------------------------------------

function PageLinkView({ pageId }: { pageId: string }) {
  const pub = useContext(PublicRenderContext);
  if (pub) {
    const href = pub.hrefFor(pageId);
    const title = pub.titleFor(pageId) || 'Page';
    return href ? (
      <Link href={href} className="ws-page-link my-0.5 flex w-full items-center gap-2 rounded-md px-1.5 py-1 font-medium text-fg hover:bg-surface-2">
        <FileText className="h-[18px] w-[18px] text-fg-subtle" />
        <span className="truncate border-b border-line-strong">{title}</span>
      </Link>
    ) : null;
  }
  return <WorkspacePageLink pageId={pageId} />;
}

function WorkspacePageLink({ pageId }: { pageId: string }) {
  const page = useWorkspaceStore((s) => s.pages[pageId]);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  if (!pageId) return <span className="text-fg-subtle">Missing page</span>;
  return (
    <Link
      href={pageHref(workspaceId, pageId)}
      contentEditable={false}
      className={`ws-page-link my-0.5 flex w-full items-center gap-2 rounded-md px-1.5 py-1 font-medium hover:bg-surface-2 ${page?.deletedAt ? 'text-fg-subtle line-through' : 'text-fg'}`}
    >
      {page ? <PageIcon icon={page.icon} isDatabase={page.isDatabaseContainer} size={18} /> : <FileText className="h-[18px] w-[18px] text-fg-subtle" />}
      <span className="truncate border-b border-line-strong">{page ? page.title || 'Untitled' : 'Page you don’t have access to'}</span>
    </Link>
  );
}

const PageLink = createReactBlockSpec(
  { type: 'pageLink', propSchema: { pageId: { default: '' } }, content: 'none' },
  { render: ({ block }) => <PageLinkView pageId={block.props.pageId} /> }
);

// ---------------------------------------------------------------------------
// Web embed (allowlisted hosts only)
// ---------------------------------------------------------------------------

/** Convert share links to embeddable URLs; null when the host isn't allowlisted. */
export function toEmbedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (!(EMBED_HOST_ALLOWLIST as readonly string[]).includes(host)) return null;
  if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed/${url.pathname.slice(1)}`;
  if (host.endsWith('youtube.com') && url.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${url.searchParams.get('v')}`;
  if (host.endsWith('loom.com') && url.pathname.startsWith('/share/')) return `https://www.loom.com/embed/${url.pathname.split('/')[2]}`;
  if (host.endsWith('figma.com') && !url.pathname.startsWith('/embed')) return `https://www.figma.com/embed?embed_host=mustard&url=${encodeURIComponent(raw)}`;
  if (host === 'vimeo.com') return `https://player.vimeo.com/video/${url.pathname.split('/').filter(Boolean)[0]}`;
  return url.toString();
}

const Embed = createReactBlockSpec(
  { type: 'embed', propSchema: { url: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => {
      const [draft, setDraft] = useState('');
      const src = block.props.url ? toEmbedUrl(block.props.url) : null;
      if (!block.props.url) {
        return (
          <form
            contentEditable={false}
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) editor.updateBlock(block, { props: { url: draft.trim() } });
            }}
            className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface-2 p-3"
          >
            <ExternalLink className="h-4 w-4 text-fg-subtle" />
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Paste a YouTube, Figma, Loom, Google Maps/Docs or Vimeo link…"
              className="input h-8 flex-1"
              disabled={!editor.isEditable}
            />
            <button className="btn btn-primary btn-sm" disabled={!editor.isEditable}>Embed</button>
          </form>
        );
      }
      if (!src) {
        return (
          <a contentEditable={false} href={block.props.url} target="_blank" rel="noopener noreferrer" className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-accent-fg">
            <ExternalLink className="h-4 w-4" /> {block.props.url}
            <span className="ml-auto text-[11px] text-fg-subtle">This site can’t be embedded</span>
          </a>
        );
      }
      return (
        <div contentEditable={false} className="w-full overflow-hidden rounded-lg border border-line bg-surface-2">
          <iframe
            src={src}
            title="Embedded content"
            className="aspect-video w-full"
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms"
            allow="fullscreen; picture-in-picture; encrypted-media"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
      );
    },
  }
);

// ---------------------------------------------------------------------------
// Table of contents
// ---------------------------------------------------------------------------

type Heading = { id: string; level: number; text: string };

function TocView({ editor }: { editor: { document: unknown[]; onChange: (fn: () => void) => () => void } }) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  useEffect(() => {
    const collect = () => {
      const out: Heading[] = [];
      const walk = (blocks: unknown[]) => {
        for (const b of blocks as { id: string; type: string; props: { level?: number }; content?: unknown; children?: unknown[] }[]) {
          if (b.type === 'heading' && Array.isArray(b.content)) {
            const text = (b.content as { type: string; text?: string }[]).map((c) => c.text || '').join('');
            if (text.trim()) out.push({ id: b.id, level: b.props.level || 1, text });
          }
          if (b.children?.length) walk(b.children);
        }
      };
      walk(editor.document);
      setHeadings(out);
    };
    collect();
    return editor.onChange(collect);
  }, [editor]);
  return (
    <nav contentEditable={false} aria-label="Table of contents" className="w-full rounded-lg border border-line bg-surface/60 px-3 py-2">
      <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
        <ListTree className="h-3.5 w-3.5" /> Contents
      </p>
      {headings.length === 0 && <p className="text-sm text-fg-subtle">Add headings to build the table of contents.</p>}
      {headings.map((h) => (
        <button
          key={h.id}
          type="button"
          onClick={() => document.querySelector(`[data-id="${h.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          style={{ paddingLeft: (h.level - 1) * 14 }}
          className="block w-full truncate py-0.5 text-left text-sm text-fg-muted underline-offset-2 hover:text-fg hover:underline"
        >
          {h.text}
        </button>
      ))}
    </nav>
  );
}

const TableOfContents = createReactBlockSpec(
  { type: 'toc', propSchema: {}, content: 'none' },
  { render: ({ editor }) => <TocView editor={editor as never} /> }
);

// ---------------------------------------------------------------------------
// Inline database / linked database view
// ---------------------------------------------------------------------------

function DatabaseBlockBody({ databaseId, viewId, onViewChange }: { databaseId: string; viewId: string; onViewChange?: (viewId: string) => void }) {
  if (useContext(PublicRenderContext)) {
    return <p className="rounded-md border border-dashed border-line px-3 py-2 text-sm text-fg-subtle">Databases aren’t shown on published pages.</p>;
  }
  return (
    <div contentEditable={false} className="ws-database-block w-full" onKeyDown={(e) => e.stopPropagation()} onPaste={(e) => e.stopPropagation()}>
      {databaseId ? (
        <DatabaseBlockView databaseId={databaseId} embedded initialViewId={viewId || undefined} onViewChange={onViewChange} />
      ) : (
        <p className="text-sm text-fg-subtle">Database missing</p>
      )}
    </div>
  );
}

const DatabaseBlock = createReactBlockSpec(
  // `viewId` pins the block to one of the database's views, so a page of database blocks
  // (tables, boards, charts) works as a dashboard.
  { type: 'database', propSchema: { databaseId: { default: '' }, viewId: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => (
      <DatabaseBlockBody
        databaseId={block.props.databaseId}
        viewId={block.props.viewId}
        onViewChange={editor.isEditable ? (viewId) => editor.updateBlock(block, { props: { viewId } }) : undefined}
      />
    ),
  }
);

// ---------------------------------------------------------------------------
// @mentions (people, pages, dates)
// ---------------------------------------------------------------------------

function MentionView(props: { kind: string; id: string; label: string }) {
  const pub = useContext(PublicRenderContext);
  if (pub && props.kind !== 'date') {
    const href = props.kind === 'page' ? pub.hrefFor(props.id) : null;
    const text = props.kind === 'user' ? `@${props.label || 'someone'}` : pub.titleFor(props.id) || props.label || 'Page';
    return href ? (
      <Link href={href} className="ws-mention font-medium text-fg underline decoration-line-strong underline-offset-2">{text}</Link>
    ) : (
      <span className="ws-mention font-medium text-fg">{text}</span>
    );
  }
  return <WorkspaceMentionView {...props} />;
}

function WorkspaceMentionView({ kind, id, label }: { kind: string; id: string; label: string }) {
  const page = useWorkspaceStore((s) => (kind === 'page' ? s.pages[id] : undefined));
  const member = useWorkspaceStore((s) => (kind === 'user' ? s.members.find((m) => m.uid === id) : undefined));
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  if (kind === 'page') {
    return (
      <Link href={pageHref(workspaceId, id)} className="ws-mention inline-flex items-baseline gap-1 rounded px-0.5 font-medium text-fg underline decoration-line-strong underline-offset-2 hover:bg-surface-2">
        <PageIcon icon={page?.icon} isDatabase={page?.isDatabaseContainer} size={14} className="self-center" />
        {page ? page.title || 'Untitled' : label || 'Page'}
      </Link>
    );
  }
  if (kind === 'date') {
    const d = new Date(`${id}T12:00:00`);
    const text = Number.isNaN(d.getTime()) ? id : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    return (
      <span className="ws-mention inline-flex items-baseline gap-1 rounded bg-surface-2 px-1 text-accent-fg">
        <CalendarDays className="h-3 w-3 self-center" /> {text}
      </span>
    );
  }
  return <span className="ws-mention rounded bg-accent-soft px-1 font-medium text-accent-fg">@{member?.displayName || label || 'someone'}</span>;
}

const Mention = createReactInlineContentSpec(
  {
    type: 'mention',
    propSchema: {
      kind: { default: 'user', values: ['user', 'page', 'date'] as const },
      id: { default: '' },
      label: { default: '' },
    },
    content: 'none',
  },
  { render: ({ inlineContent }) => <MentionView kind={inlineContent.props.kind} id={inlineContent.props.id} label={inlineContent.props.label} /> }
);

// ---------------------------------------------------------------------------

export const workspaceSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    callout: Callout(),
    pageLink: PageLink(),
    embed: Embed(),
    toc: TableOfContents(),
    database: DatabaseBlock(),
    button: ButtonBlock(),
    driveEmbed: DriveEmbed(),
    tabs: TabsBlock(),
    tabPanel: TabPanelBlock(),
    meetingNotes: MeetingNotesBlock(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    mention: Mention,
  },
});

export type WorkspaceEditor = typeof workspaceSchema.BlockNoteEditor;
