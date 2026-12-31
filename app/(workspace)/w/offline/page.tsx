import type { Metadata } from 'next';
import { OfflineReader } from '@/components/workspace/pwa/OfflineReader';
import { APP_NAME } from '@/lib/workspace/shared/config';

/**
 * /w/offline: saved copies of recently opened pages, shown by the service worker when a
 * workspace page can't load (public/sw.js). A static segment, so it wins over
 * /w/[workspaceId] and skips the workspace shell (which needs the network).
 */
export const metadata: Metadata = { title: `Offline · ${APP_NAME}`, robots: { index: false } };

export default function OfflinePage() {
  return <OfflineReader />;
}
