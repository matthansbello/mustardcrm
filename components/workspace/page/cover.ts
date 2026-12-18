import type React from 'react';
import type { PageCover } from '@/lib/workspace/shared/types';

/** Flat colour covers (`color:{token}`), from the CRM palette — no gradients. */
export const COVER_COLORS: Record<string, string> = {
  blue: '#1d3a6e',
  slate: '#1e222b',
  teal: '#134e4a',
  green: '#14532d',
  amber: '#713f12',
  rose: '#4c1d24',
  violet: '#3b2a6b',
  sky: '#0c4a6e',
};

export function coverStyle(cover: PageCover | null | undefined): React.CSSProperties | null {
  if (!cover?.url) return null;
  if (cover.url.startsWith('color:')) return { backgroundColor: COVER_COLORS[cover.url.slice(6)] || COVER_COLORS.slate };
  return { backgroundImage: `url("${cover.url.replace(/"/g, '%22')}")`, backgroundSize: 'cover', backgroundPosition: `center ${cover.positionY ?? 50}%` };
}
