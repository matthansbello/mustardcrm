'use client';

import React, { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { coverStyle } from '@/components/workspace/page/cover';
import { RowEditors } from '../RowEditors';
import { asFiles } from '@/lib/workspace/shared/query';
import type { FileValue, GalleryViewConfig, Page, RowRecord } from '@/lib/workspace/shared/types';
import { resolveGalleryConfig } from '@/lib/workspace/shared/views/config';
import { CardProperties, RowTitle, visibleProps, type ViewProps } from './shared';

const MIN_COL: Record<GalleryViewConfig['cardSize'], number> = { small: 180, medium: 240, large: 320 };
const PREVIEW_H: Record<GalleryViewConfig['cardSize'], number> = { small: 104, medium: 140, large: 200 };

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp)(\?|#|$)/i;
const isImage = (f: FileValue) => (f.contentType ? f.contentType.startsWith('image/') && f.contentType !== 'image/svg+xml' : IMAGE_EXT.test(f.name || f.url));

function firstImage(row: RowRecord, propIds: string[]): FileValue | null {
  for (const id of propIds) {
    const img = asFiles(row.properties[id]).find(isImage);
    if (img) return img;
  }
  return null;
}

type Preview = { kind: 'image'; url: string } | { kind: 'cover'; style: React.CSSProperties } | { kind: 'text'; text: string } | { kind: 'none' };

function previewFor(row: RowRecord, page: Page | undefined, cfg: GalleryViewConfig, filesIds: string[]): Preview {
  const text = (): Preview => (page?.plainTextPreview?.trim() ? { kind: 'text', text: page.plainTextPreview.trim() } : { kind: 'none' });
  const image = (ids: string[]): Preview | null => {
    const f = firstImage(row, ids);
    return f ? { kind: 'image', url: f.url } : null;
  };
  switch (cfg.cardPreview) {
    case 'none':
      return { kind: 'none' };
    case 'content':
      return text();
    case 'files':
      return image(cfg.filesPropertyId ? [cfg.filesPropertyId] : filesIds) ?? { kind: 'none' };
    case 'cover':
    default: {
      // Page cover, else the first image in any files property, else the content preview.
      const style = coverStyle(page?.cover);
      if (style && page?.cover?.url.startsWith('color:')) return { kind: 'cover', style };
      if (page?.cover?.url) return { kind: 'image', url: page.cover.url };
      return image(filesIds) ?? text();
    }
  }
}

/** Gallery view (§8.1): a responsive card grid with covers, sizes and visible properties. */
export function GalleryView({ database, view, schema, rows, pagesById, ctx, editable, onOpenRow, onNewRow }: ViewProps) {
  const cfg = useMemo(() => resolveGalleryConfig(database, view, schema), [database, view, schema]);
  const props = useMemo(() => visibleProps(database, view), [database, view]);
  const filesIds = useMemo(() => database.propertyOrder.filter((id) => database.properties[id]?.type === 'files'), [database]);
  const previewH = PREVIEW_H[cfg.cardSize];

  return (
    <div>
      <ul className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${MIN_COL[cfg.cardSize]}px, 1fr))` }} aria-label={`${view.name} cards`}>
        {rows.map((row) => {
          const page = pagesById.get(row.id);
          const preview = previewFor(row, page, cfg, filesIds);
          return (
            <li key={row.id} className="min-w-0">
              <div
                role="button"
                tabIndex={0}
                aria-label={row.title || 'Untitled'}
                onClick={() => onOpenRow(row.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenRow(row.id);
                  }
                }}
                className="group cursor-pointer relative flex h-full w-full flex-col overflow-hidden rounded-lg border border-line bg-surface-2 text-left outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                <span className="absolute right-1.5 top-1.5 z-10">
                  <RowEditors rowId={row.id} compact />
                </span>
                {preview.kind !== 'none' && (
                  <span className="block w-full shrink-0 overflow-hidden border-b border-line bg-surface" style={{ height: previewH }}>
                    {preview.kind === 'image' ? (
                      // eslint-disable-next-line @next/next/no-img-element -- user uploads on arbitrary hosts; next/image needs configured domains
                      <img src={preview.url} alt="" loading="lazy" className={`h-full w-full ${cfg.fitImage ? 'object-contain' : 'object-cover'}`} />
                    ) : preview.kind === 'cover' ? (
                      <span className="block h-full w-full" style={preview.style} />
                    ) : (
                      <span className="block h-full overflow-hidden whitespace-pre-line px-3 py-2 text-[11px] leading-relaxed text-fg-subtle">{preview.text.slice(0, 600)}</span>
                    )}
                  </span>
                )}
                <span className="block p-2.5">
                  <RowTitle row={row} page={page} className="text-sm font-medium text-fg" />
                  <CardProperties row={row} props={props} ctx={ctx} max={cfg.cardSize === 'small' ? 3 : 6} />
                </span>
              </div>
            </li>
          );
        })}
        {editable && (
          <li className="min-w-0">
            <button
              type="button"
              onClick={() => onNewRow()}
              className="flex h-full min-h-24 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong text-sm text-fg-subtle hover:bg-surface/70 hover:text-fg"
            >
              <Plus className="h-4 w-4" /> New
            </button>
          </li>
        )}
      </ul>
      {rows.length === 0 && !editable && <p className="py-6 text-center text-sm text-fg-subtle">No rows match this view.</p>}
    </div>
  );
}
