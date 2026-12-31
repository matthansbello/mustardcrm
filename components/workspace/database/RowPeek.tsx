'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ChevronDown, ChevronUp, Maximize2, MessageSquarePlus, Trash2, X } from 'lucide-react';
import { PropertyCommentComposer } from '@/components/workspace/page/Discussions';
import { markEditing } from '@/lib/workspace/client/presence';
// Lazy: BlockNote loads only when a row is opened.
import { PageEditor } from '@/components/workspace/page/lazy';
import { trashWithUndo } from '@/lib/workspace/client/actions';
import { toast } from '@/lib/workspace/client/toast';
import { updatePage, usePageDoc } from '@/lib/workspace/client/hooks';
import { describeRecurrence } from '@/lib/workspace/shared/workItems';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { pageHref } from '@/lib/workspace/client/tree';
import type { QueryContext } from '@/lib/workspace/shared/query';
import type { Database, Page, PropertyDef } from '@/lib/workspace/shared/types';
import { EditableValue } from './cells';
import { PropertyTypeIcon } from './PropertyMenus';
import { toRowRecord } from './useDatabaseData';

/** Title input that saves on blur / Enter (rows and pages). */
export function TitleField({
  page,
  editable,
  className,
  placeholder = 'Untitled',
  onCommit,
}: {
  page: Page;
  editable: boolean;
  className: string;
  placeholder?: string;
  /** Called after a changed title is saved (e.g. to mirror it onto a full-page database). */
  onCommit?: (title: string) => void;
}) {
  const [value, setValue] = useState(page.title);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setValue(page.title);
  }, [page.title, focused]);
  const save = () => {
    const t = value.trim();
    if (t !== page.title) {
      const store = useWorkspaceStore.getState();
      if (store.pages[page.id]) store.upsertPage({ ...page, title: t });
      void updatePage(page.id, { title: t })
        .then(() => onCommit?.(t))
        .catch((err) => toast.error(err, 'Could not rename the page.'));
    }
  };
  return (
    <textarea
      value={value}
      rows={1}
      readOnly={!editable}
      placeholder={placeholder}
      aria-label="Title"
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        save();
      }}
      onChange={(e) => setValue(e.target.value.replace(/\n/g, ''))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      ref={(el) => {
        if (el) {
          el.style.height = 'auto';
          el.style.height = `${el.scrollHeight}px`;
        }
      }}
      className={`w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-fg-subtle ${className}`}
    />
  );
}

/** The property list shown above a row's content (peek and full page). */
export function RowProperties({
  page,
  database,
  ctx,
  editable,
  canComment = false,
  onCommented,
}: {
  page: Page;
  database: Database;
  ctx: QueryContext;
  editable: boolean;
  /** Shows a comment button per property (comments land in the page's comments panel). */
  canComment?: boolean;
  onCommented?: () => void;
}) {
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const [commenting, setCommenting] = useState<string | null>(null);
  const row = toRowRecord(page);
  const props = database.propertyOrder
    .map((id) => database.properties[id])
    .filter((p): p is PropertyDef => !!p && p.type !== 'title');
  return (
    <dl className="space-y-0.5">
      {props.map((p) => (
        <div key={p.id} className="group grid grid-cols-[minmax(120px,160px)_1fr] items-start gap-2 text-sm">
          <dt className="flex h-8 items-center gap-1.5 truncate text-fg-muted">
            <PropertyTypeIcon type={p.type} />
            <span className="truncate">{p.name}</span>
          </dt>
          <dd className="flex min-w-0 items-start gap-1" onKeyDown={() => editable && markEditing(page.id)}>
            <div className="min-w-0 flex-1">
              <EditableValue row={row} prop={p} database={database} ctx={ctx} workspaceId={workspaceId} editable={editable} wrap placeholder="Empty" />
              {commenting === p.id && (
                <div className="mt-1 max-w-md">
                  <PropertyCommentComposer pageId={page.id} propertyId={p.id} onDone={() => {
                      setCommenting(null);
                      onCommented?.();
                    }}
                  />
                </div>
              )}
            </div>
            {canComment && (
              <button
                type="button"
                aria-label={`Comment on ${p.name}`}
                className="btn btn-ghost btn-icon btn-sm mt-1 h-6 w-6 opacity-0 focus:opacity-100 group-hover:opacity-100"
                onClick={() => setCommenting((c) => (c === p.id ? null : p.id))}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
              </button>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Side peek (or centre peek) of a database row: properties + the row's own page content. */
export function RowPeek({
  rowId,
  database,
  ctx,
  editable,
  mode,
  onClose,
  onStep,
}: {
  rowId: string;
  database: Database;
  ctx: QueryContext;
  editable: boolean;
  mode: 'side_peek' | 'center_peek';
  onClose: () => void;
  onStep: (delta: -1 | 1) => void;
}) {
  const { data: page, error } = usePageDoc(rowId);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName);
      if (e.key === 'Escape' && !typing && !document.querySelector('[data-ws-popover]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (typeof document === 'undefined') return null;
  const center = mode === 'center_peek';

  return createPortal(
    <div
      className={`fixed inset-0 z-[60] flex bg-black/50 ${center ? 'items-start justify-center px-3 pt-[6vh]' : 'justify-end'}`}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={page?.title || 'Row'}
        className={`flex flex-col border-line bg-surface shadow-popover ${center ? 'max-h-[88vh] w-full max-w-3xl rounded-xl border' : 'h-dvh w-full max-w-[min(760px,100vw)] border-l'}`}
      >
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-3">
          <button type="button" aria-label="Close" onClick={onClose} className="btn btn-ghost btn-icon btn-sm">
            <X className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Previous row" onClick={() => onStep(-1)} className="btn btn-ghost btn-icon btn-sm">
            <ChevronUp className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Next row" onClick={() => onStep(1)} className="btn btn-ghost btn-icon btn-sm">
            <ChevronDown className="h-4 w-4" />
          </button>
          {page && (
            <Link href={pageHref(workspaceId, page.id)} className="btn btn-ghost btn-sm">
              <Maximize2 className="h-3.5 w-3.5" /> Open as page
            </Link>
          )}
          {page && editable && (
            <button type="button" onClick={() => void trashWithUndo(page, onClose)} className="btn btn-ghost btn-sm ml-auto text-rose-300">
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-10">
          {error && <div className="alert alert-error">{error}</div>}
          {page && (
            <>
              {page.isTemplate && (
                <div className="alert alert-info mb-4 text-[13px]">
                  You’re editing a template. Pages made from it copy these properties and this content.
                  {page.recurrence?.enabled && <> It repeats: {describeRecurrence(page.recurrence)}.</>}
                </div>
              )}
              <TitleField page={page} editable={editable} className="font-display text-3xl font-bold leading-tight text-fg" />
              <div className="mt-4">
                <RowProperties page={page} database={database} ctx={ctx} editable={editable} />
              </div>
              <div className="my-5 h-px bg-line" />
              <div className="-mx-12">
                <PageEditor key={page.id} pageId={page.id} workspaceId={workspaceId} editable={editable} remoteVersion={page.lastEditedBy !== useWorkspaceStore.getState().member?.uid ? page.lastEditedAt : undefined} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
