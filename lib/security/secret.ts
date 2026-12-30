import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time comparison of a provided shared secret with the configured one. Both sides
 * are hashed first so lengths don't leak either. False when no secret is configured.
 */
export function secretMatches(provided: string | null | undefined, expected: string | undefined): boolean {
  if (!expected || !provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
