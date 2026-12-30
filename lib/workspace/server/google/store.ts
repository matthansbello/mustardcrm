/**
 * Firestore records of a member's Google connection:
 *   ws_integrations/{uid}_google   status, account, scopes (readable by its owner)
 *   ws_secrets_oauth/{uid}_google  the encrypted refresh token (server-only; rules deny all)
 * Framework-free (takes the Admin Firestore instance).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../../shared/config';
import type { GoogleFeature, WsIntegration } from '../../shared/types';
import type { EncryptedSecret } from './crypto';

export const integrationId = (uid: string) => `${uid}_google`;

/** AAD binding a ciphertext to its document. */
export const secretAad = (uid: string) => `${COLLECTIONS.oauthSecrets}/${integrationId(uid)}`;

export interface OAuthSecretDoc {
  uid: string;
  workspaceId: string;
  provider: 'google';
  /** Google account id (`sub`): a different account replaces the token. */
  googleSub: string;
  email: string;
  scopes: string[];
  refreshToken: EncryptedSecret;
  createdAt: string;
  updatedAt: string;
}

export async function loadIntegration(db: Firestore, uid: string): Promise<WsIntegration | null> {
  const snap = await db.collection(COLLECTIONS.integrations).doc(integrationId(uid)).get();
  return snap.exists ? (snap.data() as WsIntegration) : null;
}

export async function loadSecret(db: Firestore, uid: string): Promise<OAuthSecretDoc | null> {
  const snap = await db.collection(COLLECTIONS.oauthSecrets).doc(integrationId(uid)).get();
  return snap.exists ? (snap.data() as OAuthSecretDoc) : null;
}

export async function saveConnection(
  db: Firestore,
  input: {
    uid: string;
    workspaceId: string;
    email: string;
    googleSub: string;
    scopes: string[];
    features: GoogleFeature[];
    refreshToken: EncryptedSecret;
    previous: WsIntegration | null;
    previousSecret: OAuthSecretDoc | null;
  }
): Promise<WsIntegration> {
  const now = new Date().toISOString();
  const integration: WsIntegration = {
    id: integrationId(input.uid),
    uid: input.uid,
    workspaceId: input.workspaceId,
    provider: 'google',
    email: input.email,
    scopes: input.scopes,
    features: input.features,
    status: 'connected',
    connectedAt: input.previous?.status === 'connected' && input.previousSecret?.googleSub === input.googleSub ? input.previous.connectedAt : now,
    lastSyncAt: input.previous?.lastSyncAt ?? null,
    lastError: null,
  };
  const secret: OAuthSecretDoc = {
    uid: input.uid,
    workspaceId: input.workspaceId,
    provider: 'google',
    googleSub: input.googleSub,
    email: input.email,
    scopes: input.scopes,
    refreshToken: input.refreshToken,
    createdAt: input.previousSecret?.createdAt || now,
    updatedAt: now,
  };
  const batch = db.batch();
  batch.set(db.collection(COLLECTIONS.oauthSecrets).doc(integrationId(input.uid)), secret);
  batch.set(db.collection(COLLECTIONS.integrations).doc(integrationId(input.uid)), integration);
  await batch.commit();
  return integration;
}

export async function setIntegrationError(db: Firestore, uid: string, message: string, status: 'error' | 'connected' = 'error'): Promise<void> {
  await db
    .collection(COLLECTIONS.integrations)
    .doc(integrationId(uid))
    .set({ status, lastError: message.slice(0, 500) }, { merge: true })
    .catch(() => undefined);
}

export async function touchIntegration(db: Firestore, uid: string): Promise<void> {
  await db
    .collection(COLLECTIONS.integrations)
    .doc(integrationId(uid))
    .update({ lastSyncAt: new Date().toISOString(), lastError: null })
    .catch(() => undefined);
}
