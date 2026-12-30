import { redirect } from 'next/navigation';

/**
 * No landing page. Docs & Workspace is the primary app, so everyone lands there; the CRM is
 * one click away in its sidebar. (The proxy routes signed-out users to /login.)
 */
export default function RootPage() {
  redirect('/workspace');
}
