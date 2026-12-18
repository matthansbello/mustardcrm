'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { useWorkspaceStore } from '@/lib/workspace/client/store';

/** /workspace → /w/{workspaceId} once the workspace is known. */
function Redirect() {
  const router = useRouter();
  const { workspace, status, error, start } = useWorkspaceStore();
  useEffect(() => start(), [start]);
  useEffect(() => {
    if (workspace) router.replace(`/w/${workspace.id}`);
  }, [workspace, router]);
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas text-sm text-fg-muted">
      {status === 'error' ? error : <Loader2 className="h-4 w-4 animate-spin" />}
    </div>
  );
}

export default function WorkspaceEntry() {
  return (
    <AuthGuard>
      <Redirect />
    </AuthGuard>
  );
}
