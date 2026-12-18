import type { Metadata } from 'next';
import '../../(workspace)/w/[workspaceId]/workspace.css';

/** Pages published to the web: no sign-in, never indexed. */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function ShareLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-canvas">{children}</div>;
}
