'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, FileSpreadsheet, Loader2 } from 'lucide-react';
import { connectGoogle, googleApi, isNotConnected, openGooglePicker, type SheetsExportStatus, type SheetsFrequency } from '@/lib/workspace/client/googleApi';
import { relativeTime } from '@/lib/workspace/client/format';
import { toast } from '@/lib/workspace/client/toast';

/**
 * Scheduled one-way export of a database view to a Google Sheet (mount in the view's menu).
 * Exports the view's filters, sorts and visible properties, plus a link column.
 */
export function SheetsExportSettings({ viewId, editable }: { viewId: string; editable: boolean }) {
  const [current, setCurrent] = useState<SheetsExportStatus | null | undefined>(undefined);
  const [frequency, setFrequency] = useState<SheetsFrequency>('daily');
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsConnect, setNeedsConnect] = useState(false);

  const load = useCallback(async () => {
    try {
      const { export: e } = await googleApi.sheetsExport(viewId);
      setCurrent(e);
      if (e) setFrequency(e.frequency);
    } catch (err) {
      toast.error(err);
      setCurrent(null);
    }
  }, [viewId]);
  useEffect(() => void load(), [load]);

  const save = async (runNow: boolean) => {
    setBusy(true);
    try {
      const res = await googleApi.setSheetsExport({ viewId, frequency, spreadsheet: target ? target.id : current ? undefined : null, runNow });
      setCurrent(res.export);
      setTarget(null);
      if (res.error) toast.error(res.error);
      else if (res.rows !== null) toast.success(`Exported ${res.rows} rows to Google Sheets.`);
      else toast.success('Export settings saved.');
    } catch (err) {
      if (isNotConnected(err)) setNeedsConnect(true);
      else toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const chooseSheet = async () => {
    try {
      const [file] = await openGooglePicker({ kind: 'sheets', title: 'Export into which spreadsheet?' });
      if (file) setTarget({ id: file.id, name: file.name });
    } catch (err) {
      if (isNotConnected(err)) setNeedsConnect(true);
      else toast.error(err);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await googleApi.deleteSheetsExport(viewId);
      setCurrent(null);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  if (current === undefined) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-[13px] text-fg-subtle">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Google Sheets…
      </div>
    );
  }

  return (
    <div className="px-3 py-2 text-[13px]">
      <p className="flex items-center gap-2 font-medium text-fg">
        <FileSpreadsheet className="h-4 w-4 text-fg-muted" /> Export to Google Sheets
      </p>
      {needsConnect ? (
        <button type="button" className="btn btn-primary btn-sm mt-2" onClick={() => void connectGoogle('sheets').catch((e) => toast.error(e))}>
          Connect Google Sheets
        </button>
      ) : (
        <>
          {current && (
            <div className="mt-1.5 text-fg-muted">
              <a href={current.spreadsheetUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                {current.sheetTitle} <ExternalLink className="h-3 w-3" />
              </a>
              <p className="text-[12px] text-fg-subtle">
                {current.lastRunAt ? `Last export ${relativeTime(current.lastRunAt)}${current.lastRowCount !== null ? ` · ${current.lastRowCount} rows` : ''}` : 'Not exported yet'}
              </p>
              {current.lastError && <p className="alert alert-error mt-1 text-[12px]">{current.lastError}</p>}
            </div>
          )}
          {editable ? (
            <div className="mt-2 space-y-2">
              <label className="label" htmlFor={`freq-${viewId}`}>Update</label>
              <select id={`freq-${viewId}`} className="input py-1 text-[13px]" value={frequency} onChange={(e) => setFrequency(e.target.value as SheetsFrequency)}>
                <option value="hourly">Every hour</option>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
              </select>
              <p className="text-[12px] text-fg-subtle">
                Into: {target ? target.name : current ? current.sheetTitle : 'a new spreadsheet'}{' '}
                <button type="button" className="text-accent hover:underline" onClick={() => void chooseSheet()}>
                  choose…
                </button>
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save(true)}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : current ? 'Save & export now' : 'Start exporting'}
                </button>
                {current && (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void stop()}>
                    Stop
                  </button>
                )}
              </div>
            </div>
          ) : (
            !current && <p className="mt-1 text-[12px] text-fg-subtle">Only editors can set up exports.</p>
          )}
        </>
      )}
    </div>
  );
}
