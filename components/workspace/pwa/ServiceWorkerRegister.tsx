'use client';
/**
 * Registers the workspace service worker (public/sw.js) in production builds only, scoped
 * to /w/ so CRM routes are never controlled by it. Set NEXT_PUBLIC_DISABLE_SW=true to turn
 * it off (it then unregisters itself on the next visit).
 */
import { useEffect } from 'react';

export const SW_SCOPE = '/w/';

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    if (process.env.NEXT_PUBLIC_DISABLE_SW === 'true') {
      void navigator.serviceWorker.getRegistration(SW_SCOPE).then((r) => r?.unregister());
      return;
    }
    const register = () =>
      navigator.serviceWorker
        .register('/sw.js', { scope: SW_SCOPE, updateViaCache: 'none' })
        .then((reg) => {
          // Keep the offline page in step with the deployed build (once per tab session).
          if (reg.active && navigator.onLine && !sessionStorage.getItem('mustard-sw-refreshed')) {
            sessionStorage.setItem('mustard-sw-refreshed', '1');
            reg.active.postMessage({ type: 'refresh-offline-shell' });
          }
        })
        .catch(() => undefined);
    // Don't compete with the first page load.
    if (document.readyState === 'complete') setTimeout(register, 3000);
    else window.addEventListener('load', () => setTimeout(register, 3000), { once: true });
  }, []);
  return null;
}
