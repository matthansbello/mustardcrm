/**
 * Encryption of OAuth refresh tokens at rest (notionprd.md §8.3).
 *
 *  - Preferred: Cloud KMS (`WS_KMS_KEY_NAME` = projects/…/locations/…/keyRings/…/cryptoKeys/…),
 *    called over REST with the server's own service-account credential (firebase-admin's).
 *  - Otherwise: AES-256-GCM with a 32-byte key from `WS_TOKEN_ENC_KEY` (base64).
 *  - Neither configured: refuse. There is never a plaintext fallback.
 *
 * Every ciphertext is bound to the document it lives in through additional authenticated
 * data (AAD), so a ciphertext copied to another user's record will not decrypt.
 * Framework-free.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Env } from './env';

export type EncryptedSecret =
  | { alg: 'kms'; keyName: string; ciphertext: string }
  | { alg: 'aes-256-gcm'; keyId: string; iv: string; tag: string; ciphertext: string };

export class EncryptionConfigError extends Error {
  code = 'encryption_not_configured';
  constructor(message: string) {
    super(message);
    this.name = 'EncryptionConfigError';
  }
}

export interface CryptoDeps {
  env?: Env;
  /** OAuth access token with the cloud-platform scope for KMS calls. */
  getAccessToken?: () => Promise<string>;
}

const KMS_KEY_NAME = /^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+$/;

export type EncryptionMode = { mode: 'kms'; keyName: string } | { mode: 'aes'; key: Buffer; keyId: string };

/** Which encryption is configured. Throws EncryptionConfigError with a readable message otherwise. */
export function encryptionMode(env: Env = process.env): EncryptionMode {
  const keyName = (env.WS_KMS_KEY_NAME || '').trim();
  if (keyName) {
    if (!KMS_KEY_NAME.test(keyName)) {
      throw new EncryptionConfigError('WS_KMS_KEY_NAME must look like projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>.');
    }
    return { mode: 'kms', keyName };
  }
  const raw = (env.WS_TOKEN_ENC_KEY || '').trim();
  if (raw) {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new EncryptionConfigError('WS_TOKEN_ENC_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32).');
    return { mode: 'aes', key, keyId: createHash('sha256').update(key).digest('hex').slice(0, 12) };
  }
  throw new EncryptionConfigError(
    'Google connections are disabled: the server has no token encryption key. An administrator needs to set WS_KMS_KEY_NAME (Cloud KMS) or WS_TOKEN_ENC_KEY.'
  );
}

/** Summary for the settings page (never includes key material). */
export function encryptionStatus(env: Env = process.env): { mode: 'kms' | 'aes' | null; error: string | null } {
  try {
    return { mode: encryptionMode(env).mode, error: null };
  } catch (err) {
    return { mode: null, error: err instanceof Error ? err.message : String(err) };
  }
}

async function defaultAccessToken(): Promise<string> {
  // firebase-admin's app credential: the service account (Next.js) or the runtime's default
  // credential (Cloud Functions). Its tokens carry the cloud-platform scope.
  const { getApp } = await import('firebase-admin/app');
  const credential = getApp().options.credential;
  if (!credential) throw new EncryptionConfigError('The server has no Google credential for Cloud KMS.');
  const token = await credential.getAccessToken();
  return token.access_token;
}

async function kms<T>(keyName: string, op: 'encrypt' | 'decrypt', body: Record<string, string>, deps: CryptoDeps): Promise<T> {
  const token = await (deps.getAccessToken || defaultAccessToken)();
  const res = await fetch(`https://cloudkms.googleapis.com/v1/${keyName}:${op}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    // Never log the payload; the status and Google's message are enough to fix IAM.
    throw new Error(`Cloud KMS ${op} failed (${res.status}). ${detail.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export async function encryptSecret(plaintext: string, aad: string, deps: CryptoDeps = {}): Promise<EncryptedSecret> {
  if (!plaintext) throw new Error('Nothing to encrypt.');
  const mode = encryptionMode(deps.env);
  if (mode.mode === 'kms') {
    const out = await kms<{ ciphertext: string }>(
      mode.keyName,
      'encrypt',
      { plaintext: Buffer.from(plaintext, 'utf8').toString('base64'), additionalAuthenticatedData: Buffer.from(aad, 'utf8').toString('base64') },
      deps
    );
    if (!out?.ciphertext) throw new Error('Cloud KMS returned no ciphertext.');
    return { alg: 'kms', keyName: mode.keyName, ciphertext: out.ciphertext };
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', mode.key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { alg: 'aes-256-gcm', keyId: mode.keyId, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
}

export async function decryptSecret(secret: EncryptedSecret, aad: string, deps: CryptoDeps = {}): Promise<string> {
  if (secret.alg === 'kms') {
    // The stored key name is used (key rotation inside KMS is transparent).
    const out = await kms<{ plaintext: string }>(
      secret.keyName,
      'decrypt',
      { ciphertext: secret.ciphertext, additionalAuthenticatedData: Buffer.from(aad, 'utf8').toString('base64') },
      deps
    );
    return Buffer.from(out.plaintext || '', 'base64').toString('utf8');
  }
  if (secret.alg === 'aes-256-gcm') {
    const raw = ((deps.env || process.env).WS_TOKEN_ENC_KEY || '').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new EncryptionConfigError('This token was encrypted with WS_TOKEN_ENC_KEY, which is no longer set on the server.');
    const keyId = createHash('sha256').update(key).digest('hex').slice(0, 12);
    if (keyId !== secret.keyId) throw new EncryptionConfigError('WS_TOKEN_ENC_KEY changed since this Google account was connected. Reconnect Google.');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(secret.iv, 'base64'));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(secret.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  }
  throw new Error('Unknown secret format.');
}

// ---------------------------------------------------------------------------
// Hashing of per-channel / per-webhook secrets
// ---------------------------------------------------------------------------

/** SHA-256 (base64url) of a random secret; only the hash is stored. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('base64url');
}

/** Constant-time check of a presented secret against a stored hash. */
export function secretMatchesHash(presented: string | null | undefined, storedHash: string | null | undefined): boolean {
  if (!presented || !storedHash) return false;
  const a = Buffer.from(hashSecret(presented));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Random URL-safe secret. */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
