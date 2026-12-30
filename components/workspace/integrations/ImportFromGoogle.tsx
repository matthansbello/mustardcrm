'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileSpreadsheet, FileText, FolderOpen, Loader2 } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { connectGoogle, googleApi, isNotConnected, openGooglePicker, type DetectedType, type SheetPreview } from '@/lib/workspace/client/googleApi';
import { useWorkspaceId, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { GoogleFeature } from '@/lib/workspace/shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Where the new page / database goes (default: the member's private pages). */
  parent?: ParentRef;
  defaultMode?: 'doc' | 'sheet';
}

const TYPE_LABEL: Record<DetectedType, string> = {
  title: 'Title',
  text: 'Text',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  select: 'Select',
  multi_select: 'Multi-select',
  url: 'URL',
  email: 'Email',
  phone: 'Phone',
};

/** Import a Google Doc as a page, or a Sheet tab as a database (with column type detection). */
export function ImportFromGoogle({ open, onClose, parent, defaultMode = 'doc' }: Props) {
  const router = useRouter();
  const workspaceId = useWorkspaceId();
  const upsertPage = useWorkspaceStore((s) => s.upsertPage);
  const [mode, setMode] = useState<'doc' | 'sheet'>(defaultMode);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [needs, setNeeds] = useState<GoogleFeature | null>(null);
  const [tabs, setTabs] = useState<{ title: string }[] | null>(null);
  const [spreadsheetTitle, setSpreadsheetTitle] = useState('');
  const [tab, setTab] = useState('');
  const [preview, setPreview] = useState<SheetPreview | null>(null);
  const [overrides, setOverrides] = useState<Record<number, DetectedType>>({});

  useEffect(() => {
    if (!open) return;
    setMode(defaultMode);
    setLink('');
    setNeeds(null);
    setTabs(null);
    setPreview(null);
    setOverrides({});
  }, [open, defaultMode]);

  const fail = (err: unknown, feature: GoogleFeature) => {
    if (isNotConnected(err)) setNeeds(feature);
    else toast.error(err);
  };

  const finish = (pageId: string) => {
    onClose();
    router.push(pageHref(workspaceId, pageId));
  };

  const importDoc = async (file: string) => {
    setBusy('import');
    try {
      const res = await googleApi.importDoc(file, parent);
      upsertPage(res.page);
      toast.success(res.skippedImages ? `Imported, but ${res.skippedImages} image(s) couldn’t be copied.` : 'Google Doc imported.');
      finish(res.page.id);
    } catch (err) {
      fail(err, 'drive');
    } finally {
      setBusy(null);
    }
  };

  const pick = async () => {
    setBusy('pick');
    try {
      const files = await openGooglePicker({ kind: mode === 'doc' ? 'docs' : 'sheets', title: mode === 'doc' ? 'Choose a Google Doc' : 'Choose a spreadsheet' });
      setBusy(null);
      if (!files[0]) return;
      if (mode === 'doc') await importDoc(files[0].id);
      else await loadTabs(files[0].id);
    } catch (err) {
      fail(err, mode === 'doc' ? 'drive' : 'sheets');
      setBusy(null);
    }
  };

  const loadTabs = async (spreadsheet: string) => {
    setBusy('tabs');
    try {
      const { spreadsheet: s } = await googleApi.sheetTabs(spreadsheet);
      setLink(s.spreadsheetId);
      setSpreadsheetTitle(s.title);
      setTabs(s.tabs);
      setTab(s.tabs[0]?.title || '');
      setPreview(null);
    } catch (err) {
      fail(err, 'sheets');
    } finally {
      setBusy(null);
    }
  };

  const loadPreview = async () => {
    setBusy('preview');
    try {
      const { preview: p } = await googleApi.previewSheet(link, tab);
      setPreview(p);
      setOverrides({});
    } catch (err) {
      fail(err, 'sheets');
    } finally {
      setBusy(null);
    }
  };

  const importSheet = async () => {
    if (!preview) return;
    setBusy('import');
    try {
      const columns = Object.entries(overrides).map(([index, type]) => ({ index: Number(index), type }));
      const res = await googleApi.importSheet({ spreadsheet: link, tab, parent, columns: columns.length ? columns : undefined });
      upsertPage(res.page);
      toast.success(`Imported ${res.created} row${res.created === 1 ? '' : 's'}.`);
      finish(res.page.id);
    } catch (err) {
      fail(err, 'sheets');
    } finally {
      setBusy(null);
    }
  };

  const footer = needs ? (
    <button type="button" className="btn btn-primary" onClick={() => void connectGoogle(needs).catch((e) => toast.error(e))}>
      Connect {needs === 'drive' ? 'Google Drive' : 'Google Sheets'}
    </button>
  ) : mode === 'sheet' && preview ? (
    <>
      <button type="button" className="btn btn-secondary" onClick={() => setPreview(null)} disabled={!!busy}>
        Back
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void importSheet()} disabled={!!busy}>
        {busy === 'import' ? <Loader2 className="h-4 w-4 animate-spin" /> : `Import ${preview.rowCount} rows`}
      </button>
    </>
  ) : undefined;

  return (
    <Modal isOpen={open} onClose={onClose} title="Import from Google" size="lg" locked={busy === 'import'} footer={footer}>
      {needs ? (
        <p className="text-sm text-fg-muted">
          {needs === 'drive' ? 'Connect Google Drive to import Docs. Only the files you pick are shared with the app.' : 'Connect Google Sheets to import spreadsheets.'}
        </p>
      ) : (
        <>
          <div className="mb-4 flex gap-2" role="tablist">
            {(
              [
                ['doc', 'Google Doc → page', <FileText key="d" className="h-4 w-4" />],
                ['sheet', 'Sheet → database', <FileSpreadsheet key="s" className="h-4 w-4" />],
              ] as const
            ).map(([m, label, icon]) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className={`btn btn-sm ${mode === m ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  setMode(m);
                  setTabs(null);
                  setPreview(null);
                  setLink('');
                }}
              >
                {icon} {label}
              </button>
            ))}
          </div>

          {!preview && (
            <>
              <button type="button" className="btn btn-secondary w-full justify-center" onClick={() => void pick()} disabled={!!busy}>
                {busy === 'pick' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderOpen className="h-4 w-4" />} Choose from Google Drive
              </button>
              <p className="my-3 text-center text-[12px] text-fg-subtle">or paste a link</p>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!link.trim()) return;
                  if (mode === 'doc') void importDoc(link.trim());
                  else void loadTabs(link.trim());
                }}
              >
                <input
                  className="input flex-1"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  placeholder={mode === 'doc' ? 'https://docs.google.com/document/d/…' : 'https://docs.google.com/spreadsheets/d/…'}
                />
                <button className="btn btn-primary" disabled={!!busy || !link.trim()}>
                  {busy === 'import' || busy === 'tabs' ? <Loader2 className="h-4 w-4 animate-spin" /> : mode === 'doc' ? 'Import' : 'Next'}
                </button>
              </form>
              {mode === 'doc' && <p className="hint mt-2">Headings, lists, tables, images and links are converted. A pasted link works only for Docs you’ve opened with the picker before.</p>}
            </>
          )}

          {mode === 'sheet' && tabs && !preview && (
            <div className="mt-4 rounded-md border border-line p-3">
              <p className="text-sm text-fg">{spreadsheetTitle}</p>
              <label className="label mt-2" htmlFor="sheet-tab">Tab</label>
              <div className="flex gap-2">
                <select id="sheet-tab" className="input flex-1" value={tab} onChange={(e) => setTab(e.target.value)}>
                  {tabs.map((t) => (
                    <option key={t.title} value={t.title}>
                      {t.title}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-primary" onClick={() => void loadPreview()} disabled={!!busy || !tab}>
                  {busy === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Preview'}
                </button>
              </div>
              <p className="hint mt-2">The first row is used as column names.</p>
            </div>
          )}

          {mode === 'sheet' && preview && (
            <div>
              <p className="text-sm text-fg-muted">
                <span className="text-fg">{preview.spreadsheetTitle}</span> · {preview.tab} · {preview.rowCount} rows. Check the detected column types:
              </p>
              <div className="mt-3 max-h-80 overflow-auto rounded-md border border-line">
                <table className="w-full text-[13px]">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="text-left text-fg-subtle">
                      <th className="px-3 py-2 font-medium">Column</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Example</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {preview.columns.map((c) => (
                      <tr key={c.index}>
                        <td className="px-3 py-1.5 text-fg">{c.name}</td>
                        <td className="px-3 py-1.5">
                          {c.type === 'title' ? (
                            <span className="badge badge-blue">Title</span>
                          ) : (
                            <select
                              className="input py-0.5 text-[12px]"
                              value={overrides[c.index] || c.type}
                              onChange={(e) => setOverrides({ ...overrides, [c.index]: e.target.value as DetectedType })}
                              aria-label={`Type of ${c.name}`}
                            >
                              {(Object.keys(TYPE_LABEL) as DetectedType[])
                                .filter((t) => t !== 'title')
                                .map((t) => (
                                  <option key={t} value={t}>
                                    {TYPE_LABEL[t]}
                                  </option>
                                ))}
                            </select>
                          )}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-1.5 text-fg-subtle">{preview.sample.find((r) => r[c.index])?.[c.index] || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
