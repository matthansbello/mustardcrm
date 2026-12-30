import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptionMode, encryptionStatus, encryptSecret, hashSecret, randomSecret, secretMatchesHash, type EncryptedSecret } from '../crypto';

const key = randomBytes(32).toString('base64');
const aesEnv = { WS_TOKEN_ENC_KEY: key };

afterEach(() => vi.unstubAllGlobals());

describe('token encryption (AES-256-GCM fallback)', () => {
  it('round-trips and never stores the plaintext', async () => {
    const secret = await encryptSecret('1//refresh-token-value', 'ws_secrets_oauth/u1_google', { env: aesEnv });
    expect(secret.alg).toBe('aes-256-gcm');
    expect(JSON.stringify(secret)).not.toContain('refresh-token-value');
    expect(await decryptSecret(secret, 'ws_secrets_oauth/u1_google', { env: aesEnv })).toBe('1//refresh-token-value');
  });

  it('uses a fresh IV every time', async () => {
    const a = await encryptSecret('same', 'aad', { env: aesEnv });
    const b = await encryptSecret('same', 'aad', { env: aesEnv });
    expect(a).not.toEqual(b);
  });

  it('is bound to its document (AAD): a ciphertext copied to another user fails', async () => {
    const secret = await encryptSecret('tok', 'ws_secrets_oauth/u1_google', { env: aesEnv });
    await expect(decryptSecret(secret, 'ws_secrets_oauth/u2_google', { env: aesEnv })).rejects.toThrow();
  });

  it('detects tampering', async () => {
    const secret = (await encryptSecret('tok', 'aad', { env: aesEnv })) as Extract<EncryptedSecret, { alg: 'aes-256-gcm' }>;
    const bytes = Buffer.from(secret.ciphertext, 'base64');
    bytes[0] ^= 1;
    await expect(decryptSecret({ ...secret, ciphertext: bytes.toString('base64') }, 'aad', { env: aesEnv })).rejects.toThrow();
  });

  it('explains a changed key instead of failing obscurely', async () => {
    const secret = await encryptSecret('tok', 'aad', { env: aesEnv });
    await expect(decryptSecret(secret, 'aad', { env: { WS_TOKEN_ENC_KEY: randomBytes(32).toString('base64') } })).rejects.toThrow(/changed/);
  });

  it('refuses to work without a key — never plaintext', async () => {
    expect(() => encryptionMode({})).toThrow(/no token encryption key/);
    await expect(encryptSecret('tok', 'aad', { env: {} })).rejects.toThrow(/no token encryption key/);
    expect(encryptionStatus({})).toEqual({ mode: null, error: expect.stringContaining('WS_KMS_KEY_NAME') });
  });

  it('rejects keys of the wrong size', () => {
    expect(() => encryptionMode({ WS_TOKEN_ENC_KEY: Buffer.from('short').toString('base64') })).toThrow(/32 random bytes/);
  });
});

describe('token encryption (Cloud KMS)', () => {
  const keyName = 'projects/p/locations/global/keyRings/ws/cryptoKeys/oauth';
  const env = { WS_KMS_KEY_NAME: keyName, WS_TOKEN_ENC_KEY: key };

  it('prefers KMS when configured and sends plaintext + AAD base64-encoded', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith(':encrypt')) {
        expect(Buffer.from(body.plaintext, 'base64').toString()).toBe('tok');
        expect(Buffer.from(body.additionalAuthenticatedData, 'base64').toString()).toBe('aad');
        return new Response(JSON.stringify({ name: keyName, ciphertext: Buffer.from('CIPHER').toString('base64') }));
      }
      expect(url).toBe(`https://cloudkms.googleapis.com/v1/${keyName}:decrypt`);
      expect(Buffer.from(body.additionalAuthenticatedData, 'base64').toString()).toBe('aad');
      return new Response(JSON.stringify({ plaintext: Buffer.from('tok').toString('base64') }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const deps = { env, getAccessToken: async () => 'server-token' };
    const secret = await encryptSecret('tok', 'aad', deps);
    expect(secret).toEqual({ alg: 'kms', keyName, ciphertext: Buffer.from('CIPHER').toString('base64') });
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer server-token' });
    expect(await decryptSecret(secret, 'aad', deps)).toBe('tok');
  });

  it('surfaces KMS failures (e.g. missing IAM role)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"message":"Permission denied"}}', { status: 403 })));
    await expect(encryptSecret('tok', 'aad', { env, getAccessToken: async () => 't' })).rejects.toThrow(/Cloud KMS encrypt failed \(403\)/);
  });

  it('validates the key name', () => {
    expect(() => encryptionMode({ WS_KMS_KEY_NAME: 'my-key' })).toThrow(/projects/);
  });
});

describe('channel / webhook secret hashing', () => {
  it('matches only the original secret, in constant time', () => {
    const s = randomSecret();
    const h = hashSecret(s);
    expect(h).not.toContain(s);
    expect(secretMatchesHash(s, h)).toBe(true);
    expect(secretMatchesHash(`${s}x`, h)).toBe(false);
    expect(secretMatchesHash('', h)).toBe(false);
    expect(secretMatchesHash(s, null)).toBe(false);
  });
});
