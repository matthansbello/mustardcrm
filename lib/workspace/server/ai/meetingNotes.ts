import 'server-only';
/**
 * Meeting notes jobs (notionprd.md §9.2.5). The browser uploads the audio to the page's
 * Storage folder (storage.rules already admit audio/* up to 50 MB for page editors); the
 * route starts a ws_ai_jobs doc and processes it after responding; the block polls
 * GET /api/ws/ai/meeting-notes/{jobId}.
 */
import { createAiAccessChecker, AI_BLOCK_MESSAGE } from '@/lib/workspace/core/ai';
import { recordAudit } from '@/lib/workspace/core/records';
import {
  MEETING_AUDIO_MAX_BYTES,
  MEETING_AUDIO_TYPES,
  meetingNotesRequest,
  meetingNotesSchema,
  normalizeMeetingNotes,
  planActionItemRows,
  type ActionItemInput,
  type MeetingNotesResult,
  type PlannedTaskRow,
} from '@/lib/workspace/core/ai/meetingNotes';
import { COLLECTIONS, uploadFolder } from '@/lib/workspace/shared/config';
import { newId } from '@/lib/workspace/shared/ids';
import type { Page } from '@/lib/workspace/shared/types';
import { HttpError, nowIso, type WsContext } from '../context';
import { wsBucket } from '../content';
import { assertCanEdit, assertCanView, createRows, loadPage } from '../pages';
import { loadDatabase, loadMembers } from './agentTools';
import type { AiGuard } from './guard';

export interface MeetingNotesJob {
  id: string;
  workspaceId: string;
  createdBy: string;
  kind: 'meeting_notes';
  pageId: string;
  blockId: string;
  storagePath: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string;
  progress: number;
  result: MeetingNotesResult | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A job not updated for this long is reported as failed (the worker was stopped). */
const STALE_MS = 15 * 60_000;
const SAFE_PATH = /^[A-Za-z0-9_\-./ ]{1,400}$/;

async function aiAllowed(ctx: WsContext, guard: Pick<AiGuard, 'access'>, page: Page) {
  const blocked = await guard.access.check(page);
  if (blocked === 'no_access') throw new HttpError(404, 'Page not found.', 'not_found');
  if (blocked) throw new HttpError(403, AI_BLOCK_MESSAGE[blocked], `ai_${blocked}`);
}

export async function startMeetingNotes(ctx: WsContext, guard: AiGuard, input: { pageId: string; blockId: string; storagePath: string }): Promise<MeetingNotesJob> {
  const page = await loadPage(ctx, input.pageId);
  assertCanEdit(ctx, page);
  await aiAllowed(ctx, guard, page);
  const folder = `${uploadFolder(ctx.workspaceId, page.id)}/`;
  if (!input.storagePath.startsWith(folder) || input.storagePath.includes('..') || !SAFE_PATH.test(input.storagePath)) {
    throw new HttpError(400, 'The recording must be uploaded to this page.', 'bad_request');
  }
  const file = wsBucket(ctx).file(input.storagePath);
  const [exists] = await file.exists();
  if (!exists) throw new HttpError(404, 'Recording not found. Upload it again.', 'not_found');
  const [meta] = await file.getMetadata();
  const size = Number(meta.size) || 0;
  if (size > MEETING_AUDIO_MAX_BYTES) throw new HttpError(413, `Recordings can be up to ${Math.round(MEETING_AUDIO_MAX_BYTES / 1024 / 1024)} MB for AI notes.`, 'too_large');
  if (!MEETING_AUDIO_TYPES.test(String(meta.contentType || ''))) throw new HttpError(415, 'That file isn’t a supported audio format (MP3, M4A, WAV, OGG, WebM, FLAC).', 'unsupported_type');

  const now = nowIso();
  const job: MeetingNotesJob = {
    id: newId(),
    workspaceId: ctx.workspaceId,
    createdBy: ctx.uid,
    kind: 'meeting_notes',
    pageId: page.id,
    blockId: input.blockId.slice(0, 64),
    storagePath: input.storagePath,
    status: 'queued',
    stage: 'Queued',
    progress: 0.05,
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  await ctx.db.collection(COLLECTIONS.aiJobs).doc(job.id).set(job);
  return job;
}

export async function processMeetingNotes(ctx: WsContext, guard: AiGuard, job: MeetingNotesJob): Promise<void> {
  const ref = ctx.db.collection(COLLECTIONS.aiJobs).doc(job.id);
  const progress = (patch: Partial<MeetingNotesJob>) => ref.update({ ...patch, updatedAt: nowIso() });
  try {
    await progress({ status: 'running', stage: 'Reading the recording', progress: 0.15 });
    const file = wsBucket(ctx).file(job.storagePath);
    const [[meta], [buf]] = await Promise.all([file.getMetadata(), file.download()]);
    if (buf.byteLength > MEETING_AUDIO_MAX_BYTES) throw new HttpError(413, 'The recording is too large.', 'too_large');
    // Re-check the host page right before sending (it could have been excluded meanwhile).
    const page = await loadPage(ctx, job.pageId);
    await aiAllowed(ctx, guard, page);
    const members = await loadMembers(ctx);
    await progress({ stage: 'Transcribing and summarising', progress: 0.35 });
    const mimeType = String(meta.contentType || 'audio/webm').split(';')[0];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: guard.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const { value, usage } = await guard.provider.generateObject(
      meetingNotesRequest({ mimeType, data: Buffer.from(buf).toString('base64'), today, attendees: members.map((m) => m.displayName) }),
      meetingNotesSchema
    );
    await guard.record(usage, 'meeting_notes');
    await progress({ status: 'done', stage: 'Done', progress: 1, result: JSON.parse(JSON.stringify(normalizeMeetingNotes(value))), error: null });
  } catch (err) {
    const message = err instanceof HttpError ? err.message : 'The AI couldn’t process this recording. Try again.';
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws-ai', label: 'meeting-notes', requestId: ctx.requestId, jobId: job.id, message: err instanceof Error ? err.message : String(err) }));
    await progress({ status: 'failed', stage: 'Failed', error: message }).catch(() => undefined);
  }
}

/** Status + result for anyone who can view the host page. */
export async function getMeetingNotesJob(ctx: WsContext, jobId: string): Promise<MeetingNotesJob> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) throw new HttpError(404, 'Not found.', 'not_found');
  const snap = await ctx.db.collection(COLLECTIONS.aiJobs).doc(jobId).get();
  const job = snap.exists ? (snap.data() as MeetingNotesJob) : null;
  if (!job || job.kind !== 'meeting_notes' || job.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Not found.', 'not_found');
  assertCanView(ctx, await loadPage(ctx, job.pageId));
  if ((job.status === 'queued' || job.status === 'running') && Date.now() - Date.parse(job.updatedAt) > STALE_MS) {
    return { ...job, status: 'failed', stage: 'Failed', error: 'Processing took too long and was stopped. Try again.' };
  }
  return job;
}

export interface TaskPushInput {
  databaseId: string;
  items: ActionItemInput[];
  personPropertyId?: string | null;
  datePropertyId?: string | null;
}

/** Preview (confirm: false) or create (confirm: true) Tasks rows from action items. */
export async function pushActionItems(ctx: WsContext, jobId: string, input: TaskPushInput, confirm: boolean): Promise<{ database: { id: string; title: string; personProperty: string | null; dateProperty: string | null }; rows: PlannedTaskRow[]; created?: string[] }> {
  const job = await getMeetingNotesJob(ctx, jobId);
  if (job.status !== 'done') throw new HttpError(409, 'The notes aren’t ready yet.', 'conflict');
  const access = { access: createAiAccessChecker(ctx.db, ctx.principals) };
  const { database, container } = await loadDatabase(ctx, access, input.databaseId, 'edit');
  const props = Object.values(database.properties);
  const pick = (id: string | null | undefined, type: string) => {
    if (id && database.properties[id]?.type === type) return database.properties[id];
    return props.find((p) => p.type === type) ?? null;
  };
  const person = pick(input.personPropertyId, 'person');
  const date = pick(input.datePropertyId, 'date');
  const members = await loadMembers(ctx);
  const rows = planActionItemRows(input.items, { personPropertyId: person?.id ?? null, datePropertyId: date?.id ?? null }, members);
  if (!rows.length) throw new HttpError(400, 'Choose at least one action item.', 'bad_request');
  const summary = { id: database.id, title: database.title, personProperty: person?.name ?? null, dateProperty: date?.name ?? null };
  if (!confirm) return { database: summary, rows };
  const { ids } = await createRows(ctx, database.id, rows.map((r) => ({ title: r.title, properties: r.properties })));
  await recordAudit(ctx.db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.uid,
    action: 'ai.agent_action',
    targetId: container.id,
    targetTitle: database.title,
    details: { source: 'meeting_notes', jobId, created: ids.length },
  });
  return { database: summary, rows, created: ids };
}
