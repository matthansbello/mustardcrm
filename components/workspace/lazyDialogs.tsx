'use client';
/**
 * Dialogs code-split out of the app shell (notionprd.md §9.3 performance budget). Mount
 * them only while open (`{open && <TemplateGallery open … />}`): rendering a dynamic
 * component is what starts loading its chunk.
 */
import dynamic from 'next/dynamic';

export const QuickFind = dynamic(() => import('./QuickFind').then((m) => m.QuickFind), { ssr: false });
export const ShortcutsModal = dynamic(() => import('./ShortcutsModal').then((m) => m.ShortcutsModal), { ssr: false });
export const TemplateGallery = dynamic(() => import('./templates/TemplateGallery').then((m) => m.TemplateGallery), { ssr: false });
export const ImportFromGoogle = dynamic(() => import('./integrations/ImportFromGoogle').then((m) => m.ImportFromGoogle), { ssr: false });
