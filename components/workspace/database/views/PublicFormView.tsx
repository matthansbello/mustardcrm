'use client';

import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { LogoMark } from '@/components/brand/Logo';
import { FormSubmitError, formsApi } from '@/lib/workspace/client/formsApi';
import { APP_NAME } from '@/lib/workspace/shared/config';
import type { PublicFormDefinition } from '@/lib/workspace/shared/views/form';
import { FormRenderer, SubmitFailure } from './FormFields';

/**
 * A published form (/form/{token}). No sign-in; everything shown comes from
 * /api/forms/{token}, which returns only the questions. Submissions go back to the same
 * route, which validates them and creates a row.
 */
export function PublicFormView({ token }: { token: string }) {
  const [form, setForm] = useState<PublicFormDefinition | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    formsApi
      .getPublic(token)
      .then((f) => {
        if (!alive) return;
        setForm(f);
        document.title = `${f.title || 'Form'} · ${APP_NAME}`;
      })
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [token]);

  if (error && !form) {
    return (
      <main className="mx-auto max-w-md px-6 py-24 text-center">
        <LogoMark size={32} />
        <h1 className="mt-4 font-display text-xl font-semibold text-fg">Form not available</h1>
        <p className="mt-2 text-sm text-fg-muted">{error}</p>
      </main>
    );
  }
  if (!form) {
    return (
      <div className="flex h-[60vh] items-center justify-center text-fg-subtle" role="status" aria-label="Loading">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 sm:py-16">
        <div className="relative rounded-2xl border border-line bg-surface p-6 sm:p-8">
          <FormRenderer
            title={form.title}
            description={form.description}
            fields={form.fields}
            audience="public"
            onSubmit={async (answers, honeypot) => {
              try {
                const res = await formsApi.submitPublic(token, answers, honeypot);
                return res.message || form.submitMessage;
              } catch (err) {
                if (err instanceof FormSubmitError) throw new SubmitFailure(err.message, err.errors);
                throw err;
              }
            }}
            footer={
              form.hasHiddenFileFields ? <p className="text-[12px] text-fg-subtle">Some questions (file uploads) are only available inside the workspace.</p> : undefined
            }
          />
        </div>
        <p className="mt-4 text-center text-[12px] text-fg-subtle">Never submit passwords or payment details through this form.</p>
      </main>
      <footer className="flex items-center justify-center gap-2 border-t border-line py-6 text-[12px] text-fg-subtle">
        <LogoMark size={16} /> Powered by {APP_NAME}
      </footer>
    </div>
  );
}
