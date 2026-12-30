/**
 * Google Chat incoming webhooks (notionprd.md §8.3: no user OAuth). The webhook URL embeds
 * its own key + token, so it is a secret:
 *   ws_chat_webhooks/{id}         name + scope, readable by members (to pick in automations)
 *   ws_secrets_integrations/{id}  { kind: 'chat_webhook', url } — server-only
 * Framework-free.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../../shared/config';
import { newId } from '../../shared/ids';
import type { ChatWebhook } from '../../shared/types';
import { GoogleApiError, toGoogleError } from './http';

export const MAX_CHAT_TEXT = 4000;

export interface ChatWebhookSecret {
  kind: 'chat_webhook';
  id: string;
  workspaceId: string;
  url: string;
  createdAt: string;
  createdBy: string;
}

/** Only Google Chat's webhook endpoint is accepted (https://chat.googleapis.com/v1/spaces/…). */
export function validateChatWebhookUrl(raw: string): string {
  const value = raw.trim();
  if (!value.startsWith('https://chat.googleapis.com/')) throw new Error('Paste the webhook URL from Google Chat (it starts with https://chat.googleapis.com/).');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('That webhook URL isn’t valid.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'chat.googleapis.com' || url.port || url.username || url.password) {
    throw new Error('Paste the webhook URL from Google Chat (it starts with https://chat.googleapis.com/).');
  }
  if (!/^\/v1\/spaces\/[^/]+\/messages$/.test(url.pathname)) throw new Error('That doesn’t look like a Google Chat incoming webhook URL.');
  if (value.length > 2000) throw new Error('That webhook URL is too long.');
  return url.toString();
}

/** Post a plain-text message (Chat formatting: *bold*, _italic_, <url|text>). */
export async function postChatMessage(url: string, text: string): Promise<void> {
  const safeUrl = validateChatWebhookUrl(url);
  const body = text.trim().slice(0, MAX_CHAT_TEXT);
  if (!body) throw new Error('The message is empty.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(safeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ text: body }),
      signal: controller.signal,
      redirect: 'error',
    });
    if (!res.ok) {
      const err = await toGoogleError(res);
      throw new GoogleApiError(err.status, `Google Chat refused the message (${err.status}): ${err.message}`, err.reason);
    }
  } catch (err) {
    if (err instanceof GoogleApiError) throw err;
    if ((err as { name?: string })?.name === 'AbortError') throw new Error('Google Chat took too long to answer.');
    throw new Error('Could not reach Google Chat.');
  } finally {
    clearTimeout(timer);
  }
}

export async function createChatWebhook(
  db: Firestore,
  input: { workspaceId: string; name: string; url: string; teamspaceId: string | null; databaseId: string | null; createdBy: string }
): Promise<ChatWebhook> {
  const url = validateChatWebhookUrl(input.url);
  const id = newId();
  const now = new Date().toISOString();
  const hook: ChatWebhook = {
    id,
    workspaceId: input.workspaceId,
    name: input.name.trim().slice(0, 100) || 'Google Chat',
    teamspaceId: input.teamspaceId,
    databaseId: input.databaseId,
    createdAt: now,
    createdBy: input.createdBy,
  };
  const secret: ChatWebhookSecret = { kind: 'chat_webhook', id, workspaceId: input.workspaceId, url, createdAt: now, createdBy: input.createdBy };
  const batch = db.batch();
  batch.set(db.collection(COLLECTIONS.chatWebhooks).doc(id), hook);
  batch.set(db.collection(COLLECTIONS.integrationSecrets).doc(id), secret);
  await batch.commit();
  return hook;
}

export async function loadChatWebhook(db: Firestore, workspaceId: string, id: string): Promise<{ hook: ChatWebhook; url: string } | null> {
  const [h, s] = await Promise.all([db.collection(COLLECTIONS.chatWebhooks).doc(id).get(), db.collection(COLLECTIONS.integrationSecrets).doc(id).get()]);
  if (!h.exists || !s.exists) return null;
  const hook = h.data() as ChatWebhook;
  const secret = s.data() as ChatWebhookSecret;
  if (hook.workspaceId !== workspaceId || secret.kind !== 'chat_webhook' || secret.workspaceId !== workspaceId) return null;
  return { hook, url: secret.url };
}

export async function deleteChatWebhook(db: Firestore, id: string): Promise<void> {
  const batch = db.batch();
  batch.delete(db.collection(COLLECTIONS.chatWebhooks).doc(id));
  batch.delete(db.collection(COLLECTIONS.integrationSecrets).doc(id));
  await batch.commit();
}

export async function sendToChatWebhook(db: Firestore, input: { workspaceId: string; webhookId: string; text: string }): Promise<void> {
  const found = await loadChatWebhook(db, input.workspaceId, input.webhookId);
  if (!found) throw new Error('That Google Chat webhook no longer exists.');
  await postChatMessage(found.url, input.text);
}
