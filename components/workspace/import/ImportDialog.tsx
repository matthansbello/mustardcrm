'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, FileArchive, FileText, Loader2, Table2, Upload } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { importExportApi } from '@/lib/workspace/client/importExportApi';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import type { ImportProgress, ImportSummary } from '@/lib/workspace/shared/importExport';
import type { ParentRef } from '@/lib/workspace/shared/schemas';

type Target = Exclude<ParentRef, { type: 'database' }>;
const MAX_BYTES = 50 * 1024 * 1024;
const keyOf = (p: Target) => (p.type === 'private' ? 'private' : `${p.type}:${p.id}`);

/**
 * Import dialog (notionprd.md §9.3): Markdown files, CSV (→ database), a ZIP of Markdown
 * (folders → nested pages) or a Notion export ZIP. The server converts and streams progress;
 * the dialog ends with a summary (and anything skipped).
 */
export function ImportDialog({ open, onClose, parent }: { open: boolean; onClose: () => void; parent?: Target }) {
  const router = useRouter();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const member = useWorkspaceStore((s) => s.member);
  const teamspaces = useWorkspaceStore((s) => s.teamspaces);
  const pages = useWorkspaceStore((s) => s.pages);
  const [file, setFile] = useState<File | null>(null);
  const [location, setLocation] = useState('private');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const locations = useMemo(() => {
    const out: { key: string; label: string; icon: string; parent: Target }[] = [];
    if (parent?.type === 'page') {
      const host = pages[parent.id];
      out.push({ key: keyOf(parent), label: `Inside “${host?.title || 'Untitled'}”`, icon: host?.icon?.type === 'emoji' ? host.icon.value : '📄', parent });
    }
    out.push({ key: 'private', label: 'Private', icon: '🔒', parent: { type: 'private' } });
    if (member && member.role !== 'guest') {
      for (const t of teamspaces
        .filter((t) => !t.archivedAt && (t.memberIds?.includes(member.uid) || member.teamspaceIds?.includes(t.id)))
        .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))) {
        out.push({ key: `teamspace:${t.id}`, label: t.name, icon: t.icon || '👥', parent: { type: 'teamspace', id: t.id } });
      }
    }
    return out;
  }, [parent, pages, member, teamspaces]);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setBusy(false);
    setProgress(null);
    setSummary(null);
    setError(null);
    const suggested = parent ? keyOf(parent) : 'private';
    setLocation(locations.some((l) => l.key === suggested) ? suggested : 'private');
    // Only on open (locations stream in with the store).
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (f: File | null | undefined) => {
    setError(null);
    if (!f) return;
    if (!/\.(md|markdown|csv|zip)$/i.test(f.name)) return setError('Choose a .md, .csv or .zip file.');
    if (f.size > MAX_BYTES) return setError('Files can be up to 50 MB. Split large exports into several ZIPs.');
    setFile(f);
  };

  const start = async () => {
    if (!file || !workspace) return;
    const target = locations.find((l) => l.key === location) ?? locations.find((l) => l.key === 'private')!;
    setBusy(true);
    setError(null);
    setProgress({ done: 0, total: 1, message: 'Uploading…' });
    try {
      const result = await importExportApi.importFile(file, target.parent, (p) => setProgress(p));
      setSummary(result);
      toast.success(`Imported “${result.title || 'Untitled'}”.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The import failed.');
    } finally {
      setBusy(false);
    }
  };

  const openResult = () => {
    if (!summary || !workspace) return;
    onClose();
    router.push(pageHref(workspace.id, summary.rootPageId));
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const Icon = file && /\.zip$/i.test(file.name) ? FileArchive : file && /\.csv$/i.test(file.name) ? Table2 : FileText;

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      locked={busy}
      size="md"
      title="Import"
      description="Markdown, CSV, a ZIP of Markdown files or a Notion export (Markdown & CSV)."
      footer={
        summary ? (
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={openResult}>
              Open “{summary.title || 'Untitled'}”
            </button>
          </>
        ) : (
          <>
            <label className="sr-only" htmlFor="import-location">
              Import into
            </label>
            <select id="import-location" className="input mr-auto h-8 w-auto min-w-40 py-0 text-sm" value={location} onChange={(e) => setLocation(e.target.value)} disabled={busy}>
              {locations.map((l) => (
                <option key={l.key} value={l.key}>
                  {l.icon} {l.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void start()} disabled={!file || busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {busy ? 'Importing…' : 'Import'}
            </button>
          </>
        )
      }
    >
      {summary ? (
        <div className="space-y-3" role="status" aria-live="polite">
          <div className="alert alert-success">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Imported {summary.pages} page{summary.pages === 1 ? '' : 's'}
              {summary.databases ? `, ${summary.databases} database${summary.databases === 1 ? '' : 's'} with ${summary.rows} row${summary.rows === 1 ? '' : 's'}` : ''}
              {summary.images ? ` and ${summary.images} image${summary.images === 1 ? '' : 's'}` : ''}.
            </span>
          </div>
          {summary.warnings.length > 0 && (
            <div className="alert alert-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <ul className="list-disc space-y-0.5 pl-4 text-[13px]">
                {summary.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {summary.skipped.length > 0 && (
            <details className="text-[13px] text-fg-muted">
              <summary className="cursor-pointer">
                {summary.skipped.length} file{summary.skipped.length === 1 ? '' : 's'} skipped (unsupported type or too large)
              </summary>
              <ul className="mt-1 max-h-40 overflow-y-auto pl-4 text-[12px] text-fg-subtle">
                {summary.skipped.map((s) => (
                  <li key={s} className="truncate">
                    {s}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div
            role="button"
            tabIndex={0}
            aria-label="Choose a file to import"
            onClick={() => !busy && inputRef.current?.click()}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !busy) {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) pick(e.dataTransfer.files?.[0]);
            }}
            className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors ${
              dragging ? 'border-accent bg-accent-soft' : 'border-line-strong bg-surface-2/40 hover:bg-surface-2'
            }`}
          >
            {file ? (
              <>
                <Icon className="h-7 w-7 text-fg-muted" />
                <span className="max-w-full truncate text-sm font-medium text-fg">{file.name}</span>
                <span className="text-[12px] text-fg-subtle">{(file.size / 1024 / 1024).toFixed(file.size > 1024 * 1024 ? 1 : 2)} MB · click to choose another</span>
              </>
            ) : (
              <>
                <Upload className="h-7 w-7 text-fg-subtle" />
                <span className="text-sm text-fg">Drop a file here or click to choose</span>
                <span className="text-[12px] text-fg-subtle">.md · .csv · .zip (up to 50 MB)</span>
              </>
            )}
          </div>
          <input ref={inputRef} type="file" accept=".md,.markdown,.csv,.zip,text/markdown,text/csv,application/zip" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />

          <ul className="space-y-1 text-[12px] text-fg-subtle">
            <li>• Folders in a ZIP become nested pages; links between files become page links.</li>
            <li>• Notion: export as “Markdown & CSV” (with sub-pages). Databases keep their columns and row pages.</li>
            <li>• A CSV becomes a database with column types detected (numbers, dates, selects…).</li>
          </ul>

          {progress && busy && (
            <div className="space-y-1.5" role="status" aria-live="polite">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.max(pct, 3)}%` }} />
              </div>
              <p className="truncate text-[12px] text-fg-muted">
                {progress.message} {progress.total > 1 ? `· ${progress.done} / ${progress.total}` : ''}
              </p>
            </div>
          )}
          {error && <div className="alert alert-error">{error}</div>}
        </div>
      )}
    </Modal>
  );
}
