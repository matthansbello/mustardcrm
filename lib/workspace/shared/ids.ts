const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Firestore-style 20 character random id. Works in the browser and Node (Web Crypto). */
export function newId(length = 20): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  // 62 * 4 = 248 < 256: reject the top 8 values so every character is equally likely.
  for (let i = 0; out.length < length; i++) {
    if (i >= bytes.length) {
      globalThis.crypto.getRandomValues(bytes);
      i = 0;
    }
    const b = bytes[i];
    if (b < 248) out += ALPHABET[b % 62];
  }
  return out;
}

/** Short id for properties, options and filter nodes (unique within one database). */
export const shortId = () => newId(8);

/** Unguessable token for public share links / form links. */
export const secretToken = () => newId(32);
