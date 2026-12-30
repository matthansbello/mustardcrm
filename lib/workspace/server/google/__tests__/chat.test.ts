import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatWebhook, loadChatWebhook, postChatMessage, sendToChatWebhook, validateChatWebhookUrl } from '../chat';
import { FakeFirestore } from './fakeFirestore';

const URL_OK = 'https://chat.googleapis.com/v1/spaces/AAAA1234/messages?key=k&token=t';

afterEach(() => vi.unstubAllGlobals());

describe('validateChatWebhookUrl', () => {
  it('accepts Google Chat webhooks only', () => {
    expect(validateChatWebhookUrl(URL_OK)).toBe(URL_OK);
    for (const bad of [
      'http://chat.googleapis.com/v1/spaces/A/messages',
      'https://chat.googleapis.com.evil.com/v1/spaces/A/messages',
      'https://evil.com/?https://chat.googleapis.com/',
      'https://chat.googleapis.com@evil.com/v1/spaces/A/messages',
      'https://chat.googleapis.com/v1/other',
      'https://chat.googleapis.com:8443/v1/spaces/A/messages',
    ]) {
      expect(() => validateChatWebhookUrl(bad), bad).toThrow();
    }
  });
});

describe('postChatMessage', () => {
  it('posts JSON text and reports refusals', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await postChatMessage(URL_OK, ' Hello team ');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL_OK);
    expect(JSON.parse(String(init.body))).toEqual({ text: 'Hello team' });
    expect(init.redirect).toBe('error');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Bad token' } }), { status: 400 })));
    await expect(postChatMessage(URL_OK, 'x')).rejects.toThrow(/refused the message \(400\): Bad token/);
    await expect(postChatMessage(URL_OK, '   ')).rejects.toThrow(/empty/);
  });
});

describe('webhook storage', () => {
  it('keeps the URL out of the member-readable document', async () => {
    const fake = new FakeFirestore();
    const db = fake.asFirestore();
    const hook = await createChatWebhook(db, { workspaceId: 'org', name: 'Ops', url: URL_OK, teamspaceId: 'ts1', databaseId: null, createdBy: 'u1' });
    expect(JSON.stringify(fake.get(`ws_chat_webhooks/${hook.id}`))).not.toContain('chat.googleapis.com');
    expect(fake.get(`ws_secrets_integrations/${hook.id}`)).toMatchObject({ kind: 'chat_webhook', url: URL_OK });
    expect(await loadChatWebhook(db, 'other-org', hook.id)).toBeNull();

    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await sendToChatWebhook(db, { workspaceId: 'org', webhookId: hook.id, text: 'Deal won' });
    expect(fetchMock).toHaveBeenCalledOnce();
    await expect(sendToChatWebhook(db, { workspaceId: 'org', webhookId: 'missing', text: 'x' })).rejects.toThrow(/no longer exists/);
  });
});
