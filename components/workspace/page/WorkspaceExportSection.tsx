'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, PackageOpen } from 'lucide-react';
import { importExportApi } from '@/lib/workspace/client/importExportApi';
import { toast } from '@/lib/workspace/client/toast';
import type { WorkspaceExportJob } from '@/lib/workspace/shared/importExport';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function when(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * Settings → Export (admins, Phase 4): builds a ZIP of every page the admin can view as Markdown
 * (folders per teamspace) plus databases as CSV. Files are kept for 7 days; downloads use a
 * short-lived signed URL.
 */
export function WorkspaceExportSection() {
  const [jobs, setJobs] = useState<WorkspaceExportJob[] | null>(null);
  const [running, setRunning] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(() => {
    importExportApi
      .listExports()
      .then((r) => setJobs(r.exports))
      .catch(() => setJobs([]));
  }, []);

  useEffect(() => load(), [load]);

  const run = async () => {
    setRunning(true);
    try {
      const { export: job } = await importExportApi.runExport();
      setJobs((list) => [job, ...(list || []).filter((j) => j.id !== job.id)]);
      if (job.status === 'done') toast.success('Export ready.');
      else if (job.status === 'failed') toast.error(job.error || 'The export failed.');
    } catch (err) {
      toast.error(err, 'Could not export the workspace.');
      load();
    } finally {
      setRunning(false);
    }
  };

  const download = async (job: WorkspaceExportJob) => {
    setOpening(job.id);
    try {
      const { url } = await importExportApi.exportUrl(job.id);
      window.location.assign(url);
    } catch (err) {
      toast.error(err, 'Could not start the download.');
    } finally {
      setOpening(null);
    }
  };

  return (
    <section className="card mt-4 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
        <PackageOpen className="h-4 w-4 text-fg-muted" /> Export workspace
      </h2>
      <p className="mt-1 text-[13px] text-fg-muted">
        Download every page you can view as Markdown in folders, with databases as CSV files. Exports are kept for 7 days.
      </p>
      <button type="button" className="btn btn-secondary btn-sm mt-3" disabled={running} onClick={() => void run()}>
        {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        {running ? 'Exporting… this can take a few minutes' : 'Export as Markdown & CSV'}
      </button>

      {jobs && jobs.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
          {jobs.map((job) => (
            <li key={job.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate text-fg">{when(job.createdAt)}</p>
                <p className="truncate text-[12px] text-fg-subtle">
                  {job.status === 'done'
                    ? `${job.pages} pages · ${job.databases} databases · ${formatBytes(job.bytes)} · expires ${when(job.expiresAt)}`
                    : job.status === 'running'
                      ? 'In progress…'
                      : job.error || 'Failed'}
                </p>
              </div>
              {job.status === 'done' ? (
                <button type="button" className="btn btn-ghost btn-sm" disabled={opening === job.id} onClick={() => void download(job)}>
                  {opening === job.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Download
                </button>
              ) : (
                <span className={`badge ${job.status === 'running' ? 'badge-blue' : 'badge-red'}`}>{job.status === 'running' ? 'Running' : 'Failed'}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
