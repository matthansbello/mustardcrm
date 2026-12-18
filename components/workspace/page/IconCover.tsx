'use client';

import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Smile, Trash2, Upload } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { Popover } from '@/components/workspace/ui/Popover';
import { updatePage } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { uploadPageFile } from '@/lib/workspace/client/upload';
import type { Page, PageCover, PageIcon as PageIconValue } from '@/lib/workspace/shared/types';

const EMOJI = [
  '📄', '📝', '📌', '📎', '📁', '📂', '🗂️', '🗒️', '📋', '📊', '📈', '📉', '🧾', '💼', '🏢', '🏦',
  '💡', '🎯', '🚀', '⭐', '✅', '☑️', '⚠️', '❗', '❓', '🔥', '⚡', '🔒', '🔑', '🛠️', '⚙️', '🧩',
  '📅', '⏰', '🗓️', '⌛', '📞', '✉️', '💬', '📣', '🤝', '👥', '👤', '🙋', '🧑‍💻', '🧠', '🎓', '📚',
  '💰', '💵', '💳', '🧮', '📦', '🚚', '🛒', '🏷️', '🌍', '🇳🇬', '🏠', '✈️', '🧪', '🎨', '🖥️', '📱',
  '🟦', '🟩', '🟨', '🟧', '🟥', '🟪', '⬛', '⬜', '🔵', '🟢', '🟡', '🟠', '🔴', '🟣', '⚫', '⚪',
];

/** Flat colour covers (`color:{token}`), from the CRM palette — no gradients. */
export const COVER_COLORS: Record<string, string> = {
  blue: '#1d3a6e',
  slate: '#1e222b',
  teal: '#134e4a',
  green: '#14532d',
  amber: '#713f12',
  rose: '#4c1d24',
  violet: '#3b2a6b',
  sky: '#0c4a6e',
};

export function coverStyle(cover: PageCover | null | undefined): React.CSSProperties | null {
  if (!cover?.url) return null;
  if (cover.url.startsWith('color:')) return { backgroundColor: COVER_COLORS[cover.url.slice(6)] || COVER_COLORS.slate };
  return { backgroundImage: `url("${cover.url.replace(/"/g, '%22')}")`, backgroundSize: 'cover', backgroundPosition: `center ${cover.positionY ?? 50}%` };
}

async function save(page: Page, patch: { icon?: PageIconValue | null; cover?: PageCover | null }) {
  try {
    await updatePage(page.id, patch);
  } catch (err) {
    toast.error(err, 'Could not update the page.');
  }
}

export function IconPicker({ page, anchor, onClose }: { page: Page; anchor: HTMLElement | null; onClose: () => void }) {
  const [custom, setCustom] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = (icon: PageIconValue | null) => {
    onClose();
    void save(page, { icon });
  };

  return (
    <Popover open={!!anchor} anchor={anchor} onClose={onClose} width={320}>
      <div className="flex items-center gap-1 p-1">
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && custom.trim()) pick({ type: 'emoji', value: [...custom.trim()].slice(0, 2).join('') });
          }}
          placeholder="Type or paste an emoji"
          aria-label="Emoji"
          className="input h-8 flex-1 text-[13px]"
        />
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Upload an image icon" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
        </button>
        {page.icon && (
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Remove icon" onClick={() => pick(null)}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div className="grid grid-cols-8 gap-0.5 p-1">
        {EMOJI.map((e) => (
          <button key={e} type="button" onClick={() => pick({ type: 'emoji', value: e })} className="flex h-8 items-center justify-center rounded-md text-lg hover:bg-surface-3" aria-label={`Use ${e}`}>
            {e}
          </button>
        ))}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setUploading(true);
          try {
            const uploaded = await uploadPageFile(page.workspaceId, page.id, file);
            pick({ type: 'image', value: uploaded.url });
          } catch (err) {
            toast.error(err, 'Could not upload the image.');
          } finally {
            setUploading(false);
          }
        }}
      />
    </Popover>
  );
}

export function CoverPicker({ page, anchor, onClose }: { page: Page; anchor: HTMLElement | null; onClose: () => void }) {
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const pick = (cover: PageCover | null) => {
    onClose();
    void save(page, { cover });
  };
  return (
    <Popover open={!!anchor} anchor={anchor} onClose={onClose} width={280} align="end">
      <p className="label px-1 pt-1">Colour</p>
      <div className="grid grid-cols-4 gap-1.5 p-1">
        {Object.entries(COVER_COLORS).map(([token, color]) => (
          <button key={token} type="button" aria-label={`${token} cover`} onClick={() => pick({ url: `color:${token}`, positionY: 50 })} className="h-10 rounded-md border border-line hover:border-line-strong" style={{ backgroundColor: color }} />
        ))}
      </div>
      <div className="flex gap-1 p-1">
        <button type="button" className="btn btn-secondary btn-sm flex-1" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />} Upload image
        </button>
        {page.cover && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => pick(null)}>
            Remove
          </button>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setUploading(true);
          try {
            const uploaded = await uploadPageFile(page.workspaceId, page.id, file);
            pick({ url: uploaded.url, positionY: 50 });
          } catch (err) {
            toast.error(err, 'Could not upload the image.');
          } finally {
            setUploading(false);
          }
        }}
      />
    </Popover>
  );
}

/** Cover band + icon + "Add icon / Add cover" affordances above the title. */
export function PageHero({ page, editable }: { page: Page; editable: boolean }) {
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const [coverAnchor, setCoverAnchor] = useState<HTMLElement | null>(null);
  const style = coverStyle(page.cover);

  return (
    <>
      {style && (
        <div className="group relative h-40 w-full sm:h-52" style={style}>
          {editable && (
            <button type="button" onClick={(e) => setCoverAnchor(e.currentTarget)} className="btn btn-secondary btn-sm absolute bottom-3 right-3 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100">
              Change cover
            </button>
          )}
        </div>
      )}
      <div className="ws-page-column">
        {page.icon ? (
          <button
            type="button"
            disabled={!editable}
            onClick={(e) => setIconAnchor(e.currentTarget)}
            aria-label="Change icon"
            className={`${style ? '-mt-10' : 'mt-12'} flex h-[72px] w-[72px] items-center justify-center rounded-lg hover:bg-surface-2 disabled:hover:bg-transparent`}
          >
            <PageIcon icon={page.icon} size={60} />
          </button>
        ) : (
          <div className={style ? 'h-6' : 'h-14'} />
        )}
        {editable && (
          <div className="flex h-8 items-center gap-1 text-fg-subtle opacity-70 hover:opacity-100">
            {!page.icon && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={(e) => setIconAnchor(e.currentTarget)}>
                <Smile className="h-3.5 w-3.5" /> Add icon
              </button>
            )}
            {!page.cover && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={(e) => setCoverAnchor(e.currentTarget)}>
                <ImagePlus className="h-3.5 w-3.5" /> Add cover
              </button>
            )}
          </div>
        )}
      </div>
      {iconAnchor && <IconPicker page={page} anchor={iconAnchor} onClose={() => setIconAnchor(null)} />}
      {coverAnchor && <CoverPicker page={page} anchor={coverAnchor} onClose={() => setCoverAnchor(null)} />}
    </>
  );
}
