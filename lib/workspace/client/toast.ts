'use client';

import { create } from 'zustand';

export interface Toast {
  id: number;
  message: string;
  tone: 'default' | 'error' | 'success';
  action?: { label: string; onClick: () => void };
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t) => {
    const id = ++seq;
    set({ toasts: [...get().toasts.slice(-3), { ...t, id }] });
    setTimeout(() => get().dismiss(id), t.action ? 7000 : 4000);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = {
  show: (message: string, action?: Toast['action']) => useToasts.getState().push({ message, tone: 'default', action }),
  success: (message: string) => useToasts.getState().push({ message, tone: 'success' }),
  error: (err: unknown, fallback = 'Something went wrong.') =>
    useToasts.getState().push({ message: err instanceof Error ? err.message : typeof err === 'string' ? err : fallback, tone: 'error' }),
};
