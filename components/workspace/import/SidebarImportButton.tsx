'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import { Upload } from 'lucide-react';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

/** Loaded only when opened (performance budget). */
const ImportDialog = dynamic(() => import('./ImportDialog').then((m) => m.ImportDialog), { ssr: false });

/** Sidebar "Import" entry: Markdown, CSV, Markdown ZIP and Notion export ZIP. Hidden for guests. */
export function SidebarImportButton() {
  const isGuest = useWorkspaceStore((s) => s.member?.role === 'guest');
  const [open, setOpen] = useState(false);
  if (isGuest) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg lg:h-8"
      >
        <Upload className="h-4 w-4" strokeWidth={1.75} />
        Import
      </button>
      {open && <ImportDialog open onClose={() => setOpen(false)} />}
    </>
  );
}
