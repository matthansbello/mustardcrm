'use client';

import React, { useContext, useEffect, useRef, useState } from 'react';
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { createReactBlockSpec, type DefaultReactSuggestionItem } from '@blocknote/react';
import { ChevronDown, ChevronRight, ExternalLink, HardDrive, RefreshCw } from 'lucide-react';
import { connectGoogle, googleApi, isNotConnected, openGooglePicker, type DriveFile } from '@/lib/workspace/client/googleApi';
import { relativeTime } from '@/lib/workspace/client/format';
import { toast } from '@/lib/workspace/client/toast';
import { PublicRenderContext } from '../schema';

/**
 * Google Drive embed (notionprd.md §3.5 Drive): a rich card for a Drive file with an optional
 * inline preview (Drive's own /preview iframe, which applies the viewer's Drive permissions —
 * nothing is proxied through Mustard). File metadata is stored in the block props when the file
 * is picked and refreshed in the background when the viewer has Drive connected.
 *
 * Register as `driveEmbed: DriveEmbed()` in workspaceSchema and add `driveEmbedSlashItem(editor)`
 * to the slash menu.
 */

const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const PREVIEWABLE = /^(application\/vnd\.google-apps\.(document|spreadsheet|presentation|drawing)|application\/pdf|image\/|video\/)/;
const KIND: Record<string, string> = {
  'application/vnd.google-apps.document': 'Google Doc',
  'application/vnd.google-apps.spreadsheet': 'Google Sheet',
  'application/vnd.google-apps.presentation': 'Google Slides',
  'application/vnd.google-apps.form': 'Google Form',
  'application/vnd.google-apps.drawing': 'Google Drawing',
  'application/vnd.google-apps.folder': 'Folder',
  'application/pdf': 'PDF',
};

const safeHttps = (url: string) => (/^https:\/\/[^\s"'<>]+$/.test(url) ? url : '');
/** Google-hosted images only (icons/thumbnails come from Drive). */
const safeGoogleImage = (url: string) => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)(googleusercontent\.com|gstatic\.com|google\.com)$/.test(u.hostname) ? url : '';
  } catch {
    return '';
  }
};

export const driveViewUrl = (fileId: string) => `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
const previewUrl = (fileId: string) => `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;

type DriveProps = {
  fileId: string;
  name: string;
  mimeType: string;
  iconLink: string;
  webViewLink: string;
  thumbnailLink: string;
  modifiedTime: string;
  ownerName: string;
  preview: string;
};

function DriveEmbedView({ props, editable, onUpdate }: { props: DriveProps; editable: boolean; onUpdate: (p: Partial<DriveProps>) => void }) {
  const publicRender = useContext(PublicRenderContext);
  const [open, setOpen] = useState(props.preview === 'open');
  const [refreshing, setRefreshing] = useState(false);
  const refreshed = useRef(false);
  const validId = FILE_ID.test(props.fileId);

  const applyFile = (f: DriveFile) => {
    const next: Partial<DriveProps> = {
      name: f.name || props.name,
      mimeType: f.mimeType || props.mimeType,
      iconLink: f.iconLink || '',
      webViewLink: f.webViewLink || '',
      thumbnailLink: f.thumbnailLink || '',
      modifiedTime: f.modifiedTime || '',
      ownerName: f.ownerName || '',
    };
    const changed = (Object.keys(next) as (keyof DriveProps)[]).some((k) => next[k] !== props[k]);
    if (changed && editable) onUpdate(next);
  };

  // Background refresh once per mount for editors with Drive connected (metadata may be stale).
  useEffect(() => {
    if (refreshed.current || publicRender || !editable || !validId) return;
    refreshed.current = true;
    googleApi
      .driveFile(props.fileId)
      .then(({ file }) => applyFile(file))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per mounted block
  }, [props.fileId]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const { file } = await googleApi.driveFile(props.fileId);
      applyFile(file);
    } catch (err) {
      if (isNotConnected(err)) void connectGoogle('drive').catch((e) => toast.error(e));
      else toast.error(err, 'Couldn’t refresh the file details.');
    } finally {
      setRefreshing(false);
    }
  };

  if (!validId) {
    return (
      <div className="flex w-full items-center gap-2 rounded-lg border border-dashed border-line px-4 py-3 text-sm text-fg-subtle" contentEditable={false}>
        <HardDrive className="h-4 w-4" /> Google Drive file unavailable
      </div>
    );
  }

  const href = safeHttps(props.webViewLink) || driveViewUrl(props.fileId);
  const icon = safeGoogleImage(props.iconLink);
  const kind = KIND[props.mimeType] || (props.mimeType ? props.mimeType.split('/').pop() : 'Drive file');
  const canPreview = PREVIEWABLE.test(props.mimeType);
  const togglePreview = () => {
    const next = !open;
    setOpen(next);
    if (editable) onUpdate({ preview: next ? 'open' : '' });
  };

  return (
    <div className="w-full overflow-hidden rounded-lg border border-line bg-surface" contentEditable={false}>
      <div className="flex items-center gap-3 px-3 py-2.5">
        {icon ? <img src={icon} alt="" className="h-5 w-5 shrink-0" referrerPolicy="no-referrer" /> : <HardDrive className="h-5 w-5 shrink-0 text-fg-muted" />}
        <div className="min-w-0 flex-1">
          <a href={href} target="_blank" rel="noopener noreferrer" className="block truncate text-sm font-medium text-fg hover:underline">
            {props.name || 'Untitled file'}
          </a>
          <p className="truncate text-[12px] text-fg-subtle">
            {kind}
            {props.ownerName ? ` · ${props.ownerName}` : ''}
            {props.modifiedTime ? ` · edited ${relativeTime(props.modifiedTime)}` : ''}
          </p>
        </div>
        {canPreview && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={togglePreview} aria-expanded={open}>
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Preview
          </button>
        )}
        {editable && !publicRender && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refresh()} disabled={refreshing} aria-label="Refresh file details" title="Refresh file details">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        )}
        <a href={href} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" aria-label="Open in Google Drive" title="Open in Google Drive">
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
      {open && canPreview && (
        <iframe
          src={previewUrl(props.fileId)}
          title={props.name || 'Google Drive preview'}
          className="h-[420px] w-full border-t border-line bg-white"
          loading="lazy"
          allow="autoplay"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  );
}

/** Block spec: register as `driveEmbed: DriveEmbed()` in workspaceSchema. */
export const DriveEmbed = createReactBlockSpec(
  {
    type: 'driveEmbed',
    propSchema: {
      fileId: { default: '' },
      name: { default: '' },
      mimeType: { default: '' },
      iconLink: { default: '' },
      webViewLink: { default: '' },
      thumbnailLink: { default: '' },
      modifiedTime: { default: '' },
      ownerName: { default: '' },
      /** 'open' when the inline preview is expanded. */
      preview: { default: '' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => <DriveEmbedView props={block.props} editable={editor.isEditable} onUpdate={(p) => editor.updateBlock(block, { props: p })} />,
  }
);

/** Block props for a picked Drive file (also used by callers inserting embeds programmatically). */
export function driveEmbedProps(file: { id: string; name: string; mimeType: string; url?: string }, meta?: DriveFile | null): DriveProps {
  return {
    fileId: file.id,
    name: meta?.name || file.name,
    mimeType: meta?.mimeType || file.mimeType,
    iconLink: meta?.iconLink || '',
    webViewLink: meta?.webViewLink || (file.url && safeHttps(file.url)) || '',
    thumbnailLink: meta?.thumbnailLink || '',
    modifiedTime: meta?.modifiedTime || '',
    ownerName: meta?.ownerName || '',
    preview: '',
  };
}

/** Slash-menu item ("/drive"): opens Google Picker and inserts one embed per picked file. Pass the page editor. */
export function driveEmbedSlashItem(editor: unknown, group = 'Embeds'): DefaultReactSuggestionItem {
  return {
    title: 'Google Drive',
    subtext: 'Embed a Drive file (Docs, Sheets, Slides, PDFs…) with a preview',
    aliases: ['drive', 'google drive', 'gdrive', 'google doc', 'google sheet', 'slides'],
    group,
    icon: <HardDrive className="h-[18px] w-[18px]" />,
    onItemClick: async () => {
      try {
        const files = await openGooglePicker({ kind: 'any', multiple: true, title: 'Embed from Google Drive' });
        for (const f of files) {
          const meta = await googleApi
            .driveFile(f.id)
            .then((r) => r.file)
            .catch(() => null);
          // Custom block types aren't in the helper's default-schema typing (same as schema.tsx's other blocks).
          insertOrUpdateBlockForSlashMenu(editor as never, { type: 'driveEmbed', props: driveEmbedProps(f, meta) } as never);
        }
      } catch (err) {
        if (isNotConnected(err)) {
          toast.show('Connect Google Drive to embed files.');
          void connectGoogle('drive').catch((e) => toast.error(e));
        } else toast.error(err, 'Couldn’t open Google Drive.');
      }
    },
  };
}
