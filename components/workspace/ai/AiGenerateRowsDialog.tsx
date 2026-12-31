'use client';

import React, { useMemo, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { aiGenerateApi, type RowsConversion } from '@/lib/workspace/client/aiGenerateApi';
import { refreshAiStatus } from '@/lib/workspace/client/aiStatus';
import { wsApi } from '@/lib/workspace/client/api';
import { useDatabase } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { valueToText } from '@/lib/workspace/shared/query';

/**
 * "Generate rows from text or a pasted list" (notionprd.md §9.2.4): AI maps the text onto the
 * database's properties; the user reviews (and removes) rows in a preview, then they are
 * created through the normal rows route (sanitised against the schema there too).
 */
export function AiGenerateRowsDialog({ databaseId, onClose }: { databaseId: string; onClose: () => void }) {
  const db = useDatabase(databaseId);
  const members = useWorkspaceStore((s) => s.members);
  const [text, setText] = useState('');
  const [result, setResult] = useState<RowsConversion | null>(null);
  const [busy, setBusy] = useState<'propose' | 'create' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const columns = useMemo(() => {
    if (!db.data || !result) return [];
    const used = new Set(result.rows.flatMap((r) => Object.keys(r.properties)));
    return (db.data.propertyOrder ?? []).map((id) => db.data!.properties[id]).filter((p) => p && used.has(p.id)).slice(0, 5);
  }, [db.data, result]);
  const ctx = useMemo(() => ({ userName: (uid: string) => members.find((m) => m.uid === uid)?.displayName || uid }), [members]);

  const propose = async () => {
    if (!text.trim()) return;
    setBusy('propose');
    setError(null);
    try {
      setResult(await aiGenerateApi.proposeRows(databaseId, text));
    } catch (err) {
      setError(aiErrorMessage(err));
      void refreshAiStatus();
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!result?.rows.length) return;
    setBusy('create');
    setError(null);
    try {
      const { created } = await wsApi.createRows(databaseId, { rows: result.rows });
      toast.success(`${created} row${created === 1 ? '' : 's'} added.`);
      onClose();
    } catch (err) {
      setError(aiErrorMessage(err));
      setBusy(null);
    }
  };

  const footer = result ? (
    <>
      <button type="button" className="btn btn-ghost" onClick={() => setResult(null)} disabled={!!busy}>
        Back
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void create()} disabled={!!busy || !result.rows.length}>
        {busy === 'create' && <Loader2 className="h-4 w-4 animate-spin" />} Add {result.rows.length} row{result.rows.length === 1 ? '' : 's'}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn-ghost" onClick={onClose}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" onClick={() => void propose()} disabled={!!busy || !text.trim()}>
        {busy === 'propose' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Preview rows
      </button>
    </>
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="lg"
      title={`Generate rows${db.data?.title ? ` in ${db.data.title}` : ''}`}
      description="Paste notes, an email or a list. AI turns it into rows you can review before they're added."
      footer={footer}
    >
      {!result ? (
        <textarea
          className="input min-h-[180px] w-full resize-y font-mono text-[13px]"
          autoFocus
          maxLength={40_000}
          value={text}
          placeholder={'e.g.\n- Call Ada about the Q1 report, due Friday, high priority\n- Book venue for the bootcamp (Tunde)\n- Send invoices to Acme and Zenith'}
          aria-label="Text to turn into rows"
          onChange={(e) => setText(e.target.value)}
        />
      ) : result.rows.length === 0 ? (
        <p className="text-sm text-fg-muted">AI didn’t find any rows in that text.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-surface-2 text-fg-subtle">
              <tr>
                <th className="px-2 py-1.5 font-medium">Title</th>
                {columns.map((p) => (
                  <th key={p.id} className="px-2 py-1.5 font-medium">
                    {p.name}
                  </th>
                ))}
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="px-2 py-1.5 text-fg">{r.title || 'Untitled'}</td>
                  {columns.map((p) => (
                    <td key={p.id} className="px-2 py-1.5 text-fg-muted">
                      {r.properties[p.id] === undefined ? '' : valueToText(r.properties[p.id], p, ctx)}
                    </td>
                  ))}
                  <td className="px-1">
                    <button
                      type="button"
                      aria-label={`Remove ${r.title || 'row'}`}
                      className="btn btn-ghost btn-icon btn-sm"
                      onClick={() => setResult({ ...result, rows: result.rows.filter((_, j) => j !== i) })}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result && result.skipped.length > 0 && <p className="mt-2 text-[12px] text-fg-subtle">Left out: {result.skipped.slice(0, 5).join(' · ')}</p>}
      {error && (
        <p className="alert alert-error mt-3 text-[13px]" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
