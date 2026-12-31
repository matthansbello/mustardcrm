'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { FileCode2, FileDown, FileText, LayoutTemplate, Loader2, Presentation, Printer } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import type { WorkspaceEditor } from '@/components/workspace/editor/schema';
import { MenuItem, MenuSeparator } from '@/components/workspace/ui/Popover';
import { downloadText, importExportApi, usePageOverlays } from '@/lib/workspace/client/importExportApi';
import { toast } from '@/lib/workspace/client/toast';
import type { Page } from '@/lib/workspace/shared/types';

/** Presentation mode is only loaded when someone presents. */
const PresentationMode = dynamic(() => import('./PresentationMode').then((m) => m.PresentationMode), { ssr: false });

/**
 * Print a standalone HTML document through a hidden, script-less iframe ("Save as PDF" in the
 * browser's print dialog). The iframe is sandboxed without allow-scripts.
 */
function printHtml(html: string, fallbackName: string) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.title = 'Print preview';
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch {
      downloadText(fallbackName, html, 'text/html;charset=utf-8');
      toast.show('Printing isn’t available here; the page was downloaded as HTML instead. Open it and print to PDF.');
    }
    setTimeout(() => iframe.remove(), 60_000);
  };
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}

/**
 * Page "…" menu entries added in Phase 4: export (Markdown, HTML, PDF via print), Present,
 * Save as template. Rendered inside PageView's menu; dialogs live in <PageOverlays>.
 */
export function PageMenuExtras({
  page,
  isContainer,
  isRow,
  isGuest,
  trashed,
  fullAccess,
  onClose,
}: {
  page: Page;
  isContainer: boolean;
  isRow: boolean;
  isGuest: boolean;
  trashed: boolean;
  fullAccess: boolean;
  onClose: () => void;
}) {
  const open = usePageOverlays((s) => s.open);

  const run = async (format: 'md' | 'html' | 'pdf') => {
    onClose();
    try {
      const { text, filename } = await importExportApi.exportPage(page.id, format);
      if (format === 'md') downloadText(filename, text, 'text/markdown;charset=utf-8');
      else if (format === 'html') downloadText(filename, text, 'text/html;charset=utf-8');
      else printHtml(text, filename);
    } catch (err) {
      toast.error(err, 'Could not export the page.');
    }
  };

  if (isContainer) return null;
  return (
    <>
      <MenuItem icon={FileDown} onClick={() => void run('md')}>
        Export as Markdown
      </MenuItem>
      <MenuItem icon={FileCode2} onClick={() => void run('html')}>
        Export as HTML
      </MenuItem>
      <MenuItem icon={Printer} onClick={() => void run('pdf')}>
        Print / Save as PDF
      </MenuItem>
      {!trashed && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={Presentation}
            onClick={() => {
              onClose();
              open('present', page.id);
            }}
          >
            Present
          </MenuItem>
          {fullAccess && !isRow && !isGuest && (
            <MenuItem
              icon={LayoutTemplate}
              onClick={() => {
                onClose();
                open('saveTemplate', page.id);
              }}
            >
              Save as template
            </MenuItem>
          )}
        </>
      )}
    </>
  );
}

/** Overlays opened from the page menu (presentation, save as template). */
export function PageOverlays({ page, editor }: { page: Page; editor: WorkspaceEditor | null }) {
  const { present, saveTemplate, close } = usePageOverlays();
  useEffect(() => () => close(), [page.id, close]);
  return (
    <>
      {present === page.id && editor && <PresentationMode page={page} editor={editor} onClose={close} />}
      {present === page.id && !editor && <PresentWaiting onClose={close} />}
      <SaveTemplateDialog page={page} open={saveTemplate === page.id} onClose={close} />
    </>
  );
}

function PresentWaiting({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(() => {
      toast.show('The page is still loading. Try Present again in a moment.');
      onClose();
    }, 4000);
    return () => clearTimeout(t);
  }, [onClose]);
  return null;
}

function SaveTemplateDialog({ page, open, onClose }: { page: Page; open: boolean; onClose: () => void }) {
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setDescription('');
  }, [open]);

  const save = async () => {
    setSaving(true);
    try {
      await importExportApi.saveTemplate(page.id, description);
      toast.success(`“${page.title || 'Untitled'}” is now a workspace template. Find it under Templates.`);
      onClose();
    } catch (err) {
      toast.error(err, 'Could not save the template.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      locked={saving}
      size="md"
      title="Save as workspace template"
      description="A copy of this page, its sub-pages and databases is added to Templates for everyone in the workspace."
      footer={
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <LayoutTemplate className="h-4 w-4" />}
            {saving ? 'Saving…' : 'Save template'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2/50 px-3 py-2 text-sm text-fg">
          <FileText className="h-4 w-4 text-fg-subtle" />
          <span className="truncate">{page.title || 'Untitled'}</span>
        </div>
        <label className="block text-[13px] text-fg-muted" htmlFor="template-description">
          Description (optional)
        </label>
        <textarea
          id="template-description"
          className="input min-h-[80px] w-full py-2"
          maxLength={300}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is this template for?"
        />
        <p className="text-[12px] text-fg-subtle">
          Members (not guests) can view and use it. Later edits to this page don’t change the template; admins and you can delete it from the gallery.
        </p>
      </div>
    </Modal>
  );
}
