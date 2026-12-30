import type { Metadata } from 'next';
import '../../(workspace)/w/[workspaceId]/workspace.css';

/** Public forms: no sign-in, never indexed. */
export const metadata: Metadata = {
  title: 'Form',
  robots: { index: false, follow: false },
};

export default function PublicFormLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-canvas">{children}</div>;
}
