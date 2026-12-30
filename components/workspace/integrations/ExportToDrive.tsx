'use client';

import React, { useState } from 'react';
import { FileDown, FileText, Loader2 } from 'lucide-react';
import { connectGoogle, googleApi, isNotConnected } from '@/lib/workspace/client/googleApi';
import { toast } from '@/lib/workspace/client/toast';

/** Menu rows: "Export to Google Doc" / "Export to PDF in Drive" (drive.file scope). */
export function ExportToDriveItems({ pageId, onDone }: { pageId: string; onDone?: () => void }) {
  const [busy, setBusy] = useState<'gdoc' | 'pdf' | null>(null);

  const run = async (format: 'gdoc' | 'pdf') => {
    setBusy(format);
    try {
      const res = await googleApi.exportToDrive(pageId, format);
      toast.show(`Saved “${res.name}” to your Drive.`, res.webViewLink ? { label: 'Open', onClick: () => window.open(res.webViewLink!, '_blank', 'noopener') } : undefined);
      onDone?.();
    } catch (err) {
      if (isNotConnected(err)) {
        toast.show('Connect Google Drive to export.', { label: 'Connect', onClick: () => void connectGoogle('drive').catch((e) => toast.error(e)) });
      } else toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const row = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2 disabled:opacity-50';
  return (
    <>
      <button type="button" className={row} disabled={!!busy} onClick={() => void run('gdoc')}>
        {busy === 'gdoc' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} Export to Google Doc
      </button>
      <button type="button" className={row} disabled={!!busy} onClick={() => void run('pdf')}>
        {busy === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />} Export to PDF in Drive
      </button>
    </>
  );
}
