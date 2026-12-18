import type { Metadata } from 'next';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { WorkspaceShell } from '@/components/workspace/WorkspaceShell';
import { APP_NAME } from '@/lib/workspace/shared/config';
import './workspace.css';

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
};

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGuard>
      <WorkspaceShell>{children}</WorkspaceShell>
    </AuthGuard>
  );
}
