'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, CheckCircle2, FileSpreadsheet, HardDrive, Loader2, Mail, RefreshCw, Users } from 'lucide-react';
import { connectGoogle, describeConnectError, googleApi, type GoogleStatus } from '@/lib/workspace/client/googleApi';
import { dateTime, relativeTime } from '@/lib/workspace/client/format';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import { useWorkspaceId } from '@/lib/workspace/client/store';
import { FEATURE_LABEL, FEATURE_SCOPES, GOOGLE_FEATURES } from '@/lib/workspace/server/google/scopes';
import type { GoogleFeature } from '@/lib/workspace/shared/types';

const FEATURE_INFO: Record<GoogleFeature, { icon: React.ReactNode; description: string }> = {
  calendar: { icon: <CalendarDays className="h-4 w-4" />, description: 'Sync database dates to a calendar, show your upcoming events on Home, create meeting notes from events.' },
  drive: { icon: <HardDrive className="h-4 w-4" />, description: 'Embed Drive files, attach them to Files properties, import Google Docs, export pages as Docs or PDFs. Only files you pick are shared with the app.' },
  sheets: { icon: <FileSpreadsheet className="h-4 w-4" />, description: 'Import a Sheet tab as a database and export database views to Sheets on a schedule.' },
  gmail: { icon: <Mail className="h-4 w-4" />, description: 'Send a page or row as an email from your own Gmail account. The app can only send, never read your mail.' },
  directory: { icon: <Users className="h-4 w-4" />, description: 'Autocomplete people from the company Google Workspace directory when inviting. Admins only.' },
};

const shortScope = (s: string) => s.replace('https://www.googleapis.com/auth/', '');

/**
 * Settings → Integrations → Google: connection status, connected account, granted scopes per
 * feature, last sync, errors; connect (incremental) and disconnect per feature or entirely.
 */
export function GoogleIntegrationsSettings() {
  const workspaceId = useWorkspaceId();
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await googleApi.status());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Google status.');
    }
  }, []);

  useEffect(() => {
    void load();
    // Result of the OAuth round-trip (?google=connected|error&reason=…&feature=…).
    const params = new URLSearchParams(window.location.search);
    const result = params.get('google');
    if (result) {
      const feature = params.get('feature') as GoogleFeature | null;
      if (result === 'connected') toast.success(`${feature ? FEATURE_LABEL[feature] : 'Google'} connected.`);
      else toast.error(describeConnectError(params.get('reason')));
      ['google', 'reason', 'feature'].forEach((k) => params.delete(k));
      const rest = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
    }
  }, [load]);

  const connect = async (feature: GoogleFeature) => {
    setBusy(feature);
    try {
      await connectGoogle(feature, window.location.pathname);
    } catch (err) {
      toast.error(err);
      setBusy(null);
    }
  };

  const turnOff = async (feature: GoogleFeature) => {
    setBusy(feature);
    try {
      await googleApi.disconnect(feature);
      toast.show(`${FEATURE_LABEL[feature]} turned off.`);
      await load();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  const disconnectAll = async () => {
    const syncs = status?.calendarSyncs.length || 0;
    const exports = status?.sheetsExports.length || 0;
    const extra = syncs || exports ? `\n\n${syncs ? `${syncs} calendar sync${syncs === 1 ? '' : 's'}` : ''}${syncs && exports ? ' and ' : ''}${exports ? `${exports} Sheets export${exports === 1 ? '' : 's'}` : ''} running on your account will stop.` : '';
    if (!window.confirm(`Disconnect your Google account? Access is revoked at Google and the stored token is deleted.${extra}`)) return;
    setBusy('all');
    try {
      await googleApi.disconnect();
      toast.show('Google disconnected.');
      await load();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className="alert alert-error mt-4">{error}</p>;
  if (!status) {
    return (
      <section className="card mt-4 flex items-center gap-2 p-5 text-sm text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading Google integrations…
      </section>
    );
  }

  const { integration, configured } = status;
  const connected = !!integration && integration.status !== 'revoked';
  const serverReady = configured.oauth && !!configured.encryption;

  return (
    <>
      <section className="card mt-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
            <GoogleMark /> Google account
          </h2>
          {connected ? (
            integration!.status === 'error' ? <span className="badge badge-red">Needs attention</span> : <span className="badge badge-green">Connected</span>
          ) : (
            <span className="badge badge-neutral">Not connected</span>
          )}
          <button type="button" className="btn btn-ghost btn-sm ml-auto" onClick={() => void load()} aria-label="Refresh status">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        {!configured.oauth && <p className="alert alert-warning mt-3">Google OAuth isn’t configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET). Ask an administrator.</p>}
        {configured.oauth && !configured.encryption && <p className="alert alert-warning mt-3">{configured.encryptionError}</p>}

        {connected ? (
          <dl className="mt-3 grid grid-cols-[140px_1fr] gap-y-2 text-sm">
            <dt className="text-fg-muted">Account</dt>
            <dd className="truncate text-fg">{integration!.email}</dd>
            <dt className="text-fg-muted">Connected</dt>
            <dd className="text-fg">{dateTime(integration!.connectedAt)}</dd>
            <dt className="text-fg-muted">Last sync</dt>
            <dd className="text-fg">{integration!.lastSyncAt ? relativeTime(integration!.lastSyncAt) : 'Not yet'}</dd>
            {integration!.lastError && (
              <>
                <dt className="text-fg-muted">Error</dt>
                <dd className="text-rose-400">{integration!.lastError}</dd>
              </>
            )}
          </dl>
        ) : (
          <p className="hint mt-2">Connect Google feature by feature: you’re only asked for the permissions that feature needs. Tokens are encrypted on the server and never sent to your browser.</p>
        )}

        <ul className="mt-4 divide-y divide-line">
          {GOOGLE_FEATURES.filter((f) => f !== 'directory' || status.isAdmin).map((f) => {
            const st = status.features[f];
            const label = FEATURE_LABEL[f];
            return (
              <li key={f} className="flex flex-wrap items-start gap-3 py-3">
                <span className="mt-0.5 text-fg-muted">{FEATURE_INFO[f].icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
                    {label}
                    {st.enabled ? (
                      <span className="badge badge-green">On</span>
                    ) : st.granted ? (
                      <span className="badge badge-neutral">Off</span>
                    ) : null}
                  </p>
                  <p className="text-[12px] text-fg-subtle">{FEATURE_INFO[f].description}</p>
                  <p className="mt-1 text-[11px] text-fg-subtle">
                    Scopes:{' '}
                    {FEATURE_SCOPES[f].map((s) => (
                      <code key={s} className={`mr-1 rounded px-1 ${st.granted ? 'bg-emerald-500/10 text-emerald-300' : 'bg-surface-2'}`}>
                        {shortScope(s)}
                      </code>
                    ))}
                  </p>
                </div>
                {st.enabled ? (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void turnOff(f)}>
                    {busy === f ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Turn off'}
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !serverReady} onClick={() => void connect(f)}>
                    {busy === f ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : st.granted ? 'Turn on' : 'Connect'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {connected && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <p className="hint flex-1">Turning a feature off stops the app using it. Disconnect revokes all access at Google.</p>
            <button type="button" className="btn btn-danger btn-sm" disabled={!!busy} onClick={() => void disconnectAll()}>
              {busy === 'all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Disconnect Google'}
            </button>
          </div>
        )}
      </section>

      {(status.calendarSyncs.length > 0 || status.sheetsExports.length > 0) && (
        <section className="card mt-4 p-5">
          <h2 className="text-sm font-semibold text-fg">Running on your Google account</h2>
          <ul className="mt-3 divide-y divide-line">
            {status.calendarSyncs.map((s) => (
              <li key={`${s.databaseId}_${s.propertyId}`} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <CalendarDays className="h-4 w-4 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <Link href={pageHref(workspaceId, s.containerPageId)} className="text-fg hover:underline">
                    {s.databaseTitle} · {s.propertyName}
                  </Link>
                  <p className="text-[12px] text-fg-subtle">
                    → {s.calendarName} · {s.direction === 'two_way' ? 'Two-way' : 'One-way'} · last sync {s.lastSyncAt ? relativeTime(s.lastSyncAt) : 'pending'}
                  </p>
                  {s.lastError && <p className="text-[12px] text-rose-400">{s.lastError}</p>}
                </div>
                {s.lastError ? <AlertTriangle className="h-4 w-4 text-amber-400" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              </li>
            ))}
            {status.sheetsExports.map((e) => (
              <li key={e.viewId} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <FileSpreadsheet className="h-4 w-4 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <Link href={pageHref(workspaceId, e.containerPageId)} className="text-fg hover:underline">
                    {e.databaseTitle}
                  </Link>{' '}
                  →{' '}
                  <a href={e.spreadsheetUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                    {e.sheetTitle}
                  </a>
                  <p className="text-[12px] text-fg-subtle">
                    {e.frequency} · {e.lastRunAt ? `last run ${relativeTime(e.lastRunAt)}${e.lastRowCount !== null ? `, ${e.lastRowCount} rows` : ''}` : 'not run yet'}
                    {!e.enabled && ' · paused'}
                  </p>
                  {e.lastError && <p className="text-[12px] text-rose-400">{e.lastError}</p>}
                </div>
                {e.lastError ? <AlertTriangle className="h-4 w-4 text-amber-400" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              </li>
            ))}
          </ul>
          {!configured.calendarPush && status.calendarSyncs.some((s) => s.direction === 'two_way') && (
            <p className="hint mt-2">Calendar → workspace changes arrive with the nightly resync: the server has no public HTTPS address for Google push notifications.</p>
          )}
        </section>
      )}
    </>
  );
}

export function GoogleMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2-1.9 3.2-4.7 3.2-8z" />
      <path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.3V7.1H2.1a11 11 0 0 0 0 9.9l3.7-2.8z" />
      <path fill="#EA4335" d="M12 5.4c1.6 0 3 .6 4.2 1.6l3.1-3.1A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z" />
    </svg>
  );
}
