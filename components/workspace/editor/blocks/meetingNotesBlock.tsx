'use client';

import React, { useContext, useEffect, useRef, useState } from 'react';
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { createReactBlockSpec, type DefaultReactSuggestionItem } from '@blocknote/react';
import { AudioLines, Check, ChevronDown, ChevronRight, ClipboardList, Loader2, Mic, RotateCcw, Square, Upload } from 'lucide-react';
import { aiErrorMessage, aiRequest } from '@/lib/workspace/client/aiApi';
import { wsRequest } from '@/lib/workspace/client/api';
import { useAiOnPage } from '@/lib/workspace/client/aiStatus';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { uploadPageFile } from '@/lib/workspace/client/upload';
import { MEETING_AUDIO_MAX_BYTES, meetingNotesToBlocks, type MeetingNotesResult } from '@/lib/workspace/core/ai/meetingNotes';
import type { AgentBlock } from '@/lib/workspace/core/ai/agent';
import { PublicRenderContext } from '../schema';
import { ButtonBlockHostContext } from './buttonBlock';

/**
 * "Meeting notes" block (notionprd.md §9.2.5, slash item /meeting): record in the browser
 * (MediaRecorder) or upload an audio file → Storage (page folder) → POST /api/ws/ai/meeting-notes
 * starts a job → the block polls it and shows transcript, summary, decisions and action items.
 * "Insert into page" converts the notes to blocks; action items can be pushed to a Tasks
 * database (preview → confirm). Only the job id lives in the block; results are read through
 * the API (anyone who can view the page).
 *
 * Register as `meetingNotes: MeetingNotesBlock()` in workspaceSchema and add
 * `meetingNotesSlashItem(editor)` to the slash menu.
 */

interface JobView {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string;
  progress: number;
  result: MeetingNotesResult | null;
  error: string | null;
}

const RECORDER_TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** Simple blocks → BlockNote partial blocks. */
export function toBlockNote(blocks: AgentBlock[]) {
  return blocks.map((b) => {
    const content = b.text || '';
    switch (b.type) {
      case 'heading1':
      case 'heading2':
      case 'heading3':
        return { type: 'heading', props: { level: Number(b.type.slice(-1)) }, content };
      case 'bullet':
        return { type: 'bulletListItem', content };
      case 'numbered':
        return { type: 'numberedListItem', content };
      case 'todo':
        return { type: 'checkListItem', props: { checked: !!b.checked }, content };
      case 'quote':
        return { type: 'quote', content };
      case 'divider':
        return { type: 'divider' };
      default:
        return { type: 'paragraph', content };
    }
  });
}

function useJob(jobId: string): [JobView | null, () => void] {
  const [job, setJob] = useState<JobView | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const { job: next } = await wsRequest<{ job: JobView }>(`/api/ws/ai/meeting-notes/${encodeURIComponent(jobId)}`);
        if (cancelled) return;
        setJob(next);
        if (next.status === 'queued' || next.status === 'running') timer = setTimeout(poll, 2500);
      } catch (err) {
        if (!cancelled) setJob({ id: jobId, status: 'failed', stage: 'Failed', progress: 0, result: null, error: aiErrorMessage(err) });
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, tick]);
  return [job, () => setTick((t) => t + 1)];
}

function Recorder({ disabled, onFile }: { disabled: boolean; onFile: (file: File) => void }) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);
  useEffect(() => () => recRef.current?.stream.getTracks().forEach((t) => t.stop()), []);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = RECORDER_TYPES.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || '';
      // 16 kb/s Opus keeps ~2 hours under the inline-audio limit.
      const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 16_000 });
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const type = (rec.mimeType || mimeType || 'audio/webm').split(';')[0];
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        onFile(new File(chunks, `meeting-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.${ext}`, { type }));
      };
      rec.start(1000);
      recRef.current = rec;
      setSeconds(0);
      setRecording(true);
    } catch {
      toast.error('Couldn’t use the microphone. Check the browser’s permission.');
    }
  };
  const stop = () => {
    recRef.current?.stop();
    recRef.current = null;
    setRecording(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {recording ? (
        <button type="button" className="btn btn-danger btn-sm" onClick={stop}>
          <Square className="h-3.5 w-3.5" /> Stop · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </button>
      ) : (
        <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void start()}>
          <Mic className="h-3.5 w-3.5" /> Record
        </button>
      )}
      <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || recording} onClick={() => fileRef.current?.click()}>
        <Upload className="h-3.5 w-3.5" /> Upload audio
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
      {recording && <span className="flex items-center gap-1 text-xs text-rose-300"><span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" /> Recording</span>}
      <span className="text-[11px] text-fg-subtle">Up to {mb(MEETING_AUDIO_MAX_BYTES)} (about 2 hours recorded here).</span>
    </div>
  );
}

function TasksPush({ jobId, notes }: { jobId: string; notes: MeetingNotesResult }) {
  const pages = useWorkspaceStore((s) => s.pages);
  const databases = Object.values(pages).filter((p) => p.isDatabaseContainer && p.containedDatabaseId && !p.deletedAt);
  const [open, setOpen] = useState(false);
  const [databaseId, setDatabaseId] = useState('');
  const [selected, setSelected] = useState<boolean[]>(() => notes.actionItems.map(() => true));
  const [preview, setPreview] = useState<null | { database: { title: string; personProperty: string | null; dateProperty: string | null }; rows: { title: string; assignee: { name: string; displayName: string | null } | null; due: string | null }[] }>(null);
  const [busy, setBusy] = useState(false);
  const items = notes.actionItems.filter((_, i) => selected[i]);

  const call = async (op: 'preview' | 'confirm') => {
    setBusy(true);
    try {
      const res = await aiRequest<{ database: { title: string; personProperty: string | null; dateProperty: string | null }; rows: { title: string; assignee: { name: string; displayName: string | null } | null; due: string | null }[]; created?: string[] }>(
        `/api/ws/ai/meeting-notes/${encodeURIComponent(jobId)}/tasks`,
        { op, databaseId, items }
      );
      if (op === 'preview') setPreview(res);
      else {
        toast.success(`Added ${res.created?.length ?? 0} task${res.created?.length === 1 ? '' : 's'} to ${res.database.title || 'the database'}.`);
        setOpen(false);
        setPreview(null);
      }
    } catch (err) {
      toast.error(aiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!notes.actionItems.length) return null;
  if (!open) {
    return (
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)}>
        <ClipboardList className="h-3.5 w-3.5" /> Push action items to Tasks
      </button>
    );
  }
  return (
    <div className="w-full space-y-2 rounded-md border border-line p-2">
      <ul className="space-y-1">
        {notes.actionItems.map((a, i) => (
          <li key={i}>
            <label className="flex items-start gap-2 text-xs text-fg-muted">
              <input type="checkbox" checked={selected[i]} onChange={(e) => setSelected((s) => s.map((v, j) => (j === i ? e.target.checked : v)))} />
              <span>
                {a.task}
                {a.assignee ? ` — ${a.assignee}` : ''}
                {a.due ? ` (due ${a.due})` : ''}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <select className="input h-8 flex-1 text-sm" value={databaseId} onChange={(e) => (setDatabaseId(e.target.value), setPreview(null))} aria-label="Tasks database">
          <option value="">Choose a database…</option>
          {databases.map((p) => (
            <option key={p.id} value={p.containedDatabaseId!}>
              {p.title || 'Untitled database'}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!databaseId || !items.length || busy} onClick={() => void call('preview')}>
          Preview
        </button>
      </div>
      {preview && (
        <div className="space-y-1">
          <p className="text-[11px] text-fg-subtle">
            {preview.rows.length} row{preview.rows.length === 1 ? '' : 's'} in {preview.database.title || 'Untitled'} · assignee → {preview.database.personProperty ?? 'no person property'} · due → {preview.database.dateProperty ?? 'no date property'}
          </p>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto text-xs">
            {preview.rows.map((r, i) => (
              <li key={i} className="text-fg-muted">
                <span className="text-fg">{r.title}</span>
                {r.assignee && (r.assignee.displayName ? ` → ${r.assignee.displayName}` : <span className="text-amber-300"> → “{r.assignee.name}” not matched (left empty)</span>)}
                {r.due ? ` · ${r.due}` : ''}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void call('confirm')}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Create tasks
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Results({ jobId, notes, editable, onInsert }: { jobId: string; notes: MeetingNotesResult; editable: boolean; onInsert: (withTranscript: boolean) => void }) {
  const [showTranscript, setShowTranscript] = useState(false);
  return (
    <div className="space-y-3">
      {notes.summary && (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wider text-fg-subtle">Summary</h4>
          <p className="whitespace-pre-wrap text-sm text-fg">{notes.summary}</p>
        </section>
      )}
      {notes.decisions.length > 0 && (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wider text-fg-subtle">Decisions</h4>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-fg">{notes.decisions.map((d, i) => <li key={i}>{d}</li>)}</ul>
        </section>
      )}
      {notes.actionItems.length > 0 && (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wider text-fg-subtle">Action items</h4>
          <ul className="space-y-0.5 text-sm text-fg">
            {notes.actionItems.map((a, i) => (
              <li key={i}>
                ☐ {a.task}
                {a.assignee && <span className="text-fg-muted"> — {a.assignee}</span>}
                {a.due && <span className="text-fg-muted"> (due {a.due})</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {notes.transcript && (
        <section>
          <button type="button" className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-fg-subtle hover:text-fg" onClick={() => setShowTranscript((v) => !v)} aria-expanded={showTranscript}>
            {showTranscript ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Transcript
          </button>
          {showTranscript && <p className="mt-1 max-h-80 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-fg-muted">{notes.transcript}</p>}
        </section>
      )}
      {editable && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onInsert(false)}>
            Insert into page
          </button>
          {notes.transcript && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onInsert(true)}>
              Insert with transcript
            </button>
          )}
          <TasksPush jobId={jobId} notes={notes} />
        </div>
      )}
    </div>
  );
}

interface BlockLike {
  id: string;
  props: { jobId: string; fileName: string };
}
interface EditorLike {
  isEditable: boolean;
  updateBlock: (block: BlockLike, update: { props: Partial<BlockLike['props']> }) => void;
  insertBlocks: (blocks: unknown[], ref: BlockLike, placement: 'after') => void;
}

function MeetingNotesView({ block, editor }: { block: BlockLike; editor: EditorLike }) {
  const pageId = useContext(ButtonBlockHostContext);
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const aiOn = useAiOnPage(pageId);
  const [job, retry] = useJob(block.props.jobId);
  const [uploading, setUploading] = useState<string | null>(null);

  const startFile = async (file: File) => {
    if (!pageId || !workspaceId) return;
    if (file.size > MEETING_AUDIO_MAX_BYTES) {
      toast.error(`This recording is ${mb(file.size)}. AI notes accept up to ${mb(MEETING_AUDIO_MAX_BYTES)}.`);
      return;
    }
    try {
      setUploading('Uploading…');
      const uploaded = await uploadPageFile(workspaceId, pageId, file);
      setUploading('Starting…');
      const { job: started } = await aiRequest<{ job: { id: string } }>('/api/ws/ai/meeting-notes', { pageId, blockId: block.id, storagePath: uploaded.storagePath });
      editor.updateBlock(block, { props: { jobId: started.id, fileName: file.name } });
    } catch (err) {
      toast.error(aiErrorMessage(err));
    } finally {
      setUploading(null);
    }
  };

  const insert = (withTranscript: boolean) => {
    if (!job?.result) return;
    editor.insertBlocks(toBlockNote(meetingNotesToBlocks(job.result, { includeTranscript: withTranscript })), block, 'after');
  };

  return (
    <div contentEditable={false} className="w-full space-y-3 rounded-lg border border-line bg-surface/60 p-3" onKeyDown={(e) => e.stopPropagation()}>
      <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
        <AudioLines className="h-4 w-4 text-accent-fg" aria-hidden="true" /> Meeting notes
        {block.props.fileName && <span className="truncate text-xs font-normal text-fg-subtle">· {block.props.fileName}</span>}
      </p>
      {!block.props.jobId &&
        (!aiOn ? (
          <p className="text-sm text-fg-subtle">AI isn’t available on this page (it may be excluded from AI, or AI is off).</p>
        ) : uploading ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {uploading}
          </p>
        ) : (
          <Recorder disabled={!editor.isEditable} onFile={(f) => void startFile(f)} />
        ))}
      {block.props.jobId && !job && <Loader2 className="h-4 w-4 animate-spin text-fg-subtle" />}
      {job && (job.status === 'queued' || job.status === 'running') && (
        <div className="space-y-1.5" role="status">
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {job.stage}…
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round(job.progress * 100)}%` }} />
          </div>
        </div>
      )}
      {job?.status === 'failed' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="alert alert-error flex-1 text-sm">{job.error || 'Processing failed.'}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={retry}>
            <RotateCcw className="h-3.5 w-3.5" /> Refresh
          </button>
          {editor.isEditable && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => editor.updateBlock(block, { props: { jobId: '', fileName: '' } })}>
              Start over
            </button>
          )}
        </div>
      )}
      {job?.status === 'done' && job.result && <Results jobId={job.id} notes={job.result} editable={editor.isEditable} onInsert={insert} />}
    </div>
  );
}

export const MeetingNotesBlock = createReactBlockSpec(
  { type: 'meetingNotes', propSchema: { jobId: { default: '' }, fileName: { default: '' } }, content: 'none' },
  {
    render: ({ block, editor }) => <MeetingNotesBody block={block as unknown as BlockLike} editor={editor as unknown as EditorLike} />,
  }
);

function MeetingNotesBody(props: { block: BlockLike; editor: EditorLike }) {
  if (useContext(PublicRenderContext)) return null; // AI results aren't part of published pages.
  return <MeetingNotesView {...props} />;
}

export function meetingNotesSlashItem(editor: unknown, group = 'AI'): DefaultReactSuggestionItem {
  return {
    title: 'Meeting notes',
    subtext: 'Record or upload audio; AI writes the transcript, summary and action items',
    aliases: ['meeting', 'meeting notes', 'transcribe', 'record', 'audio'],
    group,
    icon: <AudioLines className="h-[18px] w-[18px]" />,
    // Custom block types aren't in the helper's default-schema typing (same as schema.tsx's other blocks).
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor as never, { type: 'meetingNotes' } as never),
  };
}
