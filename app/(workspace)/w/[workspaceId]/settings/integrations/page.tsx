'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, Plug } from 'lucide-react';
import { ChatWebhooksSettings } from '@/components/workspace/integrations/ChatWebhooksSettings';
import { GoogleIntegrationsSettings } from '@/components/workspace/integrations/GoogleIntegrationsSettings';
import { useWorkspaceId, useWorkspaceStore } from '@/lib/workspace/client/store';
import { APP_NAME } from '@/lib/workspace/shared/config';

/** Settings → Integrations: the member's Google connection plus workspace Google Chat webhooks. */
export default function IntegrationsSettingsPage() {
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceStore((s) => s.workspace);

  useEffect(() => {
    document.title = `Integrations · ${APP_NAME}`;
  }, []);

  if (!workspace) return null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
      <Link href={`/w/${workspaceId}/settings`} className="inline-flex items-center gap-1 text-[13px] text-fg-muted hover:text-fg">
        <ArrowLeft className="h-3.5 w-3.5" /> Settings
      </Link>
      <h1 className="mt-2 flex items-center gap-2 font-display text-2xl font-bold text-fg">
        <Plug className="h-5 w-5 text-fg-muted" /> Integrations
      </h1>
      <p className="mt-1 text-sm text-fg-muted">Connect your Google account feature by feature. Mustard only asks for the access each feature needs.</p>
      <GoogleIntegrationsSettings />
      <ChatWebhooksSettings />
    </div>
  );
}
