'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/mantine/style.css';
import { useCreateBlockNote } from '@blocknote/react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { PageIcon } from '@/components/workspace/PageIcon';
import { workspaceSchema, type WorkspaceEditor } from '@/components/workspace/editor/schema';
import { MUSTARD_THEME } from '@/components/workspace/editor/theme';
import { splitSlides, type SlideBlock } from '@/lib/workspace/shared/slides';
import type { Page } from '@/lib/workspace/shared/types';

/**
 * Presentation mode (notionprd.md §9.3). The page is split into slides by
 * lib/workspace/shared/slides.ts (dividers, else H1s, else H2s), preceded by a title slide.
 * Each slide is rendered read-only by a private BlockNote editor (same schema, so callouts,
 * tables, images, databases… look as they do on the page). Keyboard: → / Space / PageDown
 * next, ← / Shift+Space / PageUp previous, Home / End, Esc closes. Swipe on touch screens.
 */
export function PresentationMode({ page, editor, onClose }: { page: Page; editor: WorkspaceEditor; onClose: () => void }) {
  // Snapshot of the document when presenting starts (edits by others don't move slides).
  const slides = useMemo(() => splitSlides(editor.document as unknown as SlideBlock[]).slides, [editor]);
  const total = slides.length + 1;
  const [index, setIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const enteredFullscreen = useRef(false);
  const touchX = useRef<number | null>(null);

  const go = useCallback((delta: number) => setIndex((i) => Math.min(Math.max(i + delta, 0), total - 1)), [total]);

  useEffect(() => {
    const el = rootRef.current;
    el?.focus();
    if (el?.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen()
        .then(() => {
          enteredFullscreen.current = true;
        })
        .catch(() => undefined);
    }
    const onFs = () => {
      if (enteredFullscreen.current && !document.fullscreenElement) onClose();
    };
    document.addEventListener('fullscreenchange', onFs);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.body.style.overflow = prevOverflow;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        go(-1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        setIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setIndex(total - 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, onClose, total]);

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Presenting ${page.title || 'Untitled'}`}
      tabIndex={-1}
      className="ws-present fixed inset-0 z-[200] flex flex-col bg-canvas text-fg outline-none"
      onTouchStart={(e) => {
        touchX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        const start = touchX.current;
        const end = e.changedTouches[0]?.clientX;
        touchX.current = null;
        if (start !== null && end !== undefined && Math.abs(end - start) > 60) go(end < start ? 1 : -1);
      }}
    >
      <style>{PRESENT_CSS}</style>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-12 sm:px-16">
        <div className="w-full max-w-5xl" aria-live="polite">
          {index === 0 ? (
            <div className="flex flex-col items-center gap-6 text-center">
              {page.icon && <PageIcon icon={page.icon} size={72} />}
              <h1 className="font-display text-5xl font-bold leading-tight text-fg sm:text-6xl">{page.title || 'Untitled'}</h1>
              <p className="text-lg text-fg-subtle">{slides.length ? `${slides.length} slide${slides.length === 1 ? '' : 's'} · press → to start` : 'This page is empty.'}</p>
            </div>
          ) : (
            <Slide key={index} blocks={slides[index - 1]} />
          )}
        </div>
      </div>
      <footer className="flex items-center gap-3 border-t border-line/60 px-4 py-2 text-sm text-fg-muted">
        <span className="min-w-0 flex-1 truncate">{page.title || 'Untitled'}</span>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Previous slide" onClick={() => go(-1)} disabled={index === 0}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="tabular-nums" aria-label={`Slide ${index + 1} of ${total}`}>
          {index + 1} / {total}
        </span>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Next slide" onClick={() => go(1)} disabled={index === total - 1}>
          <ChevronRight className="h-4 w-4" />
        </button>
        <span className="hidden items-center gap-1 text-[12px] text-fg-subtle md:flex">
          <span className="kbd">←</span>
          <span className="kbd">→</span> to move · <span className="kbd">Esc</span> to exit
        </span>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Exit presentation" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </footer>
    </div>,
    document.body
  );
}

function Slide({ blocks }: { blocks: SlideBlock[] }) {
  const editor = useCreateBlockNote({ schema: workspaceSchema, initialContent: blocks as never }, [blocks]);
  return <BlockNoteView editor={editor} editable={false} theme={MUSTARD_THEME} className="ws-editor ws-slide" sideMenu={false} formattingToolbar={false} slashMenu={false} />;
}

const PRESENT_CSS = `
  .ws-present .ws-slide .bn-editor { padding-inline: 0; font-size: clamp(1.15rem, 1.2vw + 0.8rem, 1.75rem); line-height: 1.55; }
  .ws-present .ws-slide h1.bn-inline-content { font-size: 2.4em; line-height: 1.15; }
  .ws-present .ws-slide h2.bn-inline-content { font-size: 1.8em; line-height: 1.2; }
  .ws-present .ws-slide h3.bn-inline-content { font-size: 1.4em; }
  .ws-present .ws-slide [data-content-type="heading"] { margin-bottom: 0.3em; }
  .ws-present .ws-slide img { max-height: 62vh; width: auto; margin-inline: auto; }
`;
