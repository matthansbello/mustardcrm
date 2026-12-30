'use client';

import { auth } from '@/lib/firebase/client';
import type { FormViewConfig } from '@/lib/workspace/shared/types';
import { HONEYPOT_FIELD, type PublicFormDefinition } from '@/lib/workspace/shared/views/form';
import { ApiError, wsRequest } from './api';

/** A submission the server rejected, with per-question messages. */
export class FormSubmitError extends Error {
  constructor(
    message: string,
    public errors: Record<string, string>,
    public status: number
  ) {
    super(message);
  }
}

async function parseSubmit(res: Response): Promise<{ message: string }> {
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string; errors?: Record<string, string> };
  if (!res.ok) throw new FormSubmitError(data.error || `Request failed (${res.status})`, data.errors || {}, res.status);
  return { message: data.message || '' };
}

export const formsApi = {
  /** Publish / unpublish a form view or issue a new link (edit access required). */
  setPublication: (viewId: string, action: 'publish' | 'unpublish' | 'rotate') =>
    wsRequest<{ form: FormViewConfig }>(`/api/ws/forms/${encodeURIComponent(viewId)}`, { method: 'POST', body: JSON.stringify({ action }) }),

  /** In-app submission by a signed-in member. Throws FormSubmitError with per-field errors. */
  submitInternal: async (viewId: string, answers: Record<string, unknown>) => {
    const user = auth.currentUser;
    if (!user) throw new ApiError('Sign in to continue.', 401, 'unauthenticated');
    const res = await fetch(`/api/ws/forms/${encodeURIComponent(viewId)}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify({ answers }),
    });
    return parseSubmit(res);
  },

  /** Public: the published form's questions. */
  getPublic: async (token: string): Promise<PublicFormDefinition> => {
    const res = await fetch(`/api/forms/${encodeURIComponent(token)}`, { cache: 'no-store' });
    const data = (await res.json().catch(() => ({}))) as { form?: PublicFormDefinition; error?: string };
    if (!res.ok || !data.form) throw new Error(data.error || 'This form isn’t available.');
    return data.form;
  },

  /** Public: submit answers. `honeypot` is the hidden field's value (empty for people). */
  submitPublic: async (token: string, answers: Record<string, unknown>, honeypot: string) => {
    const res = await fetch(`/api/forms/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers, [HONEYPOT_FIELD]: honeypot }),
    });
    return parseSubmit(res);
  },
};

export const publicFormUrl = (token: string) => (typeof window === 'undefined' ? `/form/${token}` : `${window.location.origin}/form/${token}`);
