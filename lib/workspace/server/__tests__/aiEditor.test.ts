import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/workspace/server/google/pageRender', () => ({ renderPage: vi.fn(async () => ({ text: 'body', url: 'u' })) }));
vi.mock('@/lib/workspace/server/google/env', () => ({ appBaseUrl: () => 'https://app' }));
vi.mock('@/lib/workspace/server/content', () => ({ wsBucket: () => ({}) }));

import { createAiAccessChecker, fakeProvider, type AiProvider } from '@/lib/workspace/core/ai';
import { editorAiInputSchema } from '@/lib/workspace/core/ai/editorPrompts';
import { prepareEditorAi, streamEditorAi } from '@/lib/workspace/server/ai/editor';
import type { AiGuard } from '@/lib/workspace/server/ai/guard';
import type { WsContext } from '@/lib/workspace/server/context';
import { principalsFor } from '@/lib/workspace/shared/permissions';

type Doc = Record<string, unknown>;
const docs = new Map<string, Doc>();
const fakeDb = {
  collection: (name: string) => ({
    doc: (id: string) => ({
      get: async () => {
        const d = docs.get(`${name}/${id}`);
        return { exists: !!d, data: () => d, get: (f: string) => d?.[f] };
      },
    }),
  }),
};

const ACL = { owners: ['owner'], editors: ['ws:ws1:member'], commenters: [], viewers: [] };
const page = (id: string, extra: Doc = {}) => ({ id, workspaceId: 'ws1', title: 'Plan', ancestorIds: [], teamspaceId: null, acl: ACL, deletedAt: null, ...extra });

function setup(uid = 'u1', role: 'member' | 'guest' = 'member') {
  const principals = principalsFor(uid, 'ws1', role, []);
  const ctx = { db: fakeDb, uid, workspaceId: 'ws1', principals, member: { role } } as unknown as WsContext;
  const stream = vi.fn(fakeProvider.stream);
  const provider: AiProvider = { ...fakeProvider, stream };
  const record = vi.fn(async () => undefined);
  const guard = {
    provider,
    workspace: {},
    timeZone: 'Africa/Lagos',
    access: createAiAccessChecker(fakeDb as never, principals),
    record,
  } as unknown as AiGuard;
  return { ctx, guard, stream, record };
}

const input = (pageId: string) => editorAiInputSchema.parse({ pageId, action: 'improve', selection: 'Our plan is gud' });

beforeEach(() => docs.clear());

describe('editor AI access', () => {
  it('refuses an AI-excluded page before calling the model', async () => {
    docs.set('ws_pages/p1', page('p1', { aiExcluded: true }));
    const { ctx, guard, stream } = setup();
    await expect(prepareEditorAi(ctx, guard, input('p1'))).rejects.toMatchObject({ code: 'ai_excluded' });
    expect(stream).not.toHaveBeenCalled();
  });

  it('refuses a page whose ancestor is AI-excluded', async () => {
    docs.set('ws_pages/root', page('root', { aiExcluded: true }));
    docs.set('ws_pages/child', page('child', { ancestorIds: ['root'] }));
    const { ctx, guard } = setup();
    await expect(prepareEditorAi(ctx, guard, input('child'))).rejects.toMatchObject({ code: 'ai_excluded' });
  });

  it('refuses when AI is off for the teamspace', async () => {
    docs.set('ws_teamspaces/t1', { id: 't1', aiEnabled: false });
    docs.set('ws_pages/p1', page('p1', { teamspaceId: 't1' }));
    const { ctx, guard } = setup();
    await expect(prepareEditorAi(ctx, guard, input('p1'))).rejects.toMatchObject({ code: 'ai_teamspace_off' });
  });

  it('refuses a page the caller cannot view (as not found)', async () => {
    docs.set('ws_pages/p1', page('p1', { acl: { owners: ['someone'], editors: [], commenters: [], viewers: [] } }));
    const { ctx, guard, stream } = setup();
    await expect(prepareEditorAi(ctx, guard, input('p1'))).rejects.toMatchObject({ status: 404, code: 'ai_no_access' });
    expect(stream).not.toHaveBeenCalled();
  });

  it('refuses pages of another workspace', async () => {
    docs.set('ws_pages/p1', page('p1', { workspaceId: 'other' }));
    const { ctx, guard } = setup();
    await expect(prepareEditorAi(ctx, guard, input('p1'))).rejects.toMatchObject({ status: 404 });
  });

  it('streams and records usage when allowed', async () => {
    docs.set('ws_pages/p1', page('p1'));
    const { ctx, guard, stream, record } = setup();
    const req = await prepareEditorAi(ctx, guard, input('p1'));
    expect(req.messages[0].text).toContain('<data label="selection">');
    const chunks: string[] = [];
    await streamEditorAi(guard, req, { chunk: (t) => chunks.push(t) }, new AbortController().signal);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(chunks.join('')).toContain('[fake fast]');
    expect(record).toHaveBeenCalledTimes(1);
  });
});
