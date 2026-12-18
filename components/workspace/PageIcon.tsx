import { FileText, Table2 } from 'lucide-react';
import type { PageIcon as PageIconValue } from '@/lib/workspace/shared/types';

interface Props {
  icon?: PageIconValue | null;
  isDatabase?: boolean;
  /** Pixel size of the glyph. */
  size?: number;
  className?: string;
}

/** Emoji / uploaded image / default glyph for a page. */
export function PageIcon({ icon, isDatabase, size = 16, className = '' }: Props) {
  if (icon?.type === 'emoji') {
    return (
      <span aria-hidden className={`inline-flex shrink-0 items-center justify-center leading-none ${className}`} style={{ width: size, height: size, fontSize: size * 0.95 }}>
        {icon.value}
      </span>
    );
  }
  if (icon?.type === 'image') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={icon.value} alt="" className={`shrink-0 rounded-sm object-cover ${className}`} style={{ width: size, height: size }} />;
  }
  const Glyph = isDatabase ? Table2 : FileText;
  return <Glyph aria-hidden className={`shrink-0 text-fg-subtle ${className}`} style={{ width: size, height: size }} strokeWidth={1.75} />;
}
