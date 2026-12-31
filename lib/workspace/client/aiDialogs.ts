'use client';
/**
 * Opens the AI generation dialogs from anywhere (slash menu, sidebar, database menu). The
 * dialogs themselves are code-split and mounted by <AiDialogsHost /> only while open.
 */
import { create } from 'zustand';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Page } from '@/lib/workspace/shared/types';

export type AiDialog =
  | { kind: 'database'; parent?: ParentRef; onCreated?: (page: Page) => void }
  | { kind: 'rows'; databaseId: string };

interface State {
  dialog: AiDialog | null;
  open: (d: AiDialog) => void;
  close: () => void;
}

export const useAiDialogStore = create<State>((set) => ({
  dialog: null,
  open: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
}));

export const openAiDialog = (d: AiDialog) => useAiDialogStore.getState().open(d);
