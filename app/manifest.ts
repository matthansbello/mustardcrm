import type { MetadataRoute } from 'next';
import { DEFAULT_WORKSPACE_ID } from '@/lib/workspace/shared/config';

/**
 * Lets people install Mustard (home screen / desktop app) with the proper icon and colours.
 * Opens straight into the workspace (inside the service worker's /w/ scope, so it can show
 * saved pages offline); `id` keeps the identity of installs made when start_url was
 * /workspace. The scope is the whole site so CRM links stay in the app window.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/workspace',
    name: 'Mustard',
    short_name: 'Mustard',
    description: 'Docs, wikis, projects and CRM for your team.',
    start_url: `/w/${DEFAULT_WORKSPACE_ID}`,
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0b0d12',
    theme_color: '#0b0d12',
    categories: ['productivity', 'business'],
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [{ name: 'Open the CRM', short_name: 'CRM', url: '/dashboard', icons: [{ src: '/icon-192.png', sizes: '192x192' }] }],
  };
}
