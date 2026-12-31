'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { useAiDialogStore } from '@/lib/workspace/client/aiDialogs';

const AiGenerateDatabaseDialog = dynamic(() => import('./AiGenerateDatabaseDialog').then((m) => m.AiGenerateDatabaseDialog), { ssr: false });
const AiGenerateRowsDialog = dynamic(() => import('./AiGenerateRowsDialog').then((m) => m.AiGenerateRowsDialog), { ssr: false });

/** Mounted once in the workspace shell; renders (and loads) a dialog only while one is open. */
export function AiDialogsHost() {
  const dialog = useAiDialogStore((s) => s.dialog);
  const close = useAiDialogStore((s) => s.close);
  if (!dialog) return null;
  if (dialog.kind === 'database') return <AiGenerateDatabaseDialog parent={dialog.parent} onCreated={dialog.onCreated} onClose={close} />;
  return <AiGenerateRowsDialog databaseId={dialog.databaseId} onClose={close} />;
}
