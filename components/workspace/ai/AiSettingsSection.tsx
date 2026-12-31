'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Toggle } from '@/components/workspace/automations/Toggle';
import { RebuildIndexButton } from './RebuildIndexButton';
import { wsRequest } from '@/lib/workspace/client/api';
import { refreshAiStatus, useAiStatus } from '@/lib/workspace/client/aiStatus';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { DEFAULT_AI_LIMITS } from '@/lib/workspace/shared/config';
import type { AiFeature, AiLimits, AiUsageCounters, Workspace } from '@/lib/workspace/shared/types';

interface UsageReport {
  month: string;
  total: AiUsageCounters;
  byMember: (AiUsageCounters & { uid: string })[];
  byFeature: (AiUsageCounters & { feature: AiFeature })[];
  history: (AiUsageCounters & { month: string })[];
}

const FEATURE_LABEL: Record<AiFeature, string> = {
  editor: 'Writing in the editor',
  generate_page: 'Generate page',
  generate_database: 'Generate database',
  generate_rows: 'Generate rows',
  generate_formula: 'Write formula',
  smart_search: 'Smart search',
  autofill: 'AI autofill',
  ask: 'Ask the workspace',
  embed: 'Search indexing',
  agent: 'Workspace agent',
  meeting_notes: 'Meeting notes',
  image: 'Images',
};

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const fmtUsd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
const tokensOf = (c: AiUsageCounters) => c.inputTokens + c.outputTokens;
const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** Settings → AI (admins): workspace switch, limits and the usage / cost dashboard (§9.2). */
export function AiSettingsSection() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const members = useWorkspaceStore((s) => s.members);
  const status = useAiStatus();
  const settings = workspace?.settings;
  const limits: AiLimits = { ...DEFAULT_AI_LIMITS, ...(settings?.aiLimits ?? {}) };
  const [draft, setDraft] = useState({ user: String(limits.userMonthlyTokens), workspace: String(limits.workspaceMonthlyTokens), perMinute: String(limits.perMinute) });
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  const loadReport = useCallback((m: string | null) => {
    setLoadingReport(true);
    wsRequest<UsageReport>(`/api/ws/ai/usage${m ? `?month=${encodeURIComponent(m)}` : ''}`)
      .then(setReport)
      .catch((err) => toast.error(err, 'Could not load AI usage.'))
      .finally(() => setLoadingReport(false));
  }, []);
  useEffect(() => loadReport(month), [loadReport, month]);

  const save = async (input: { aiEnabled?: boolean; aiLimits?: Partial<AiLimits> }, done: string) => {
    setBusy(true);
    try {
      const { workspace: next } = await wsRequest<{ workspace: Workspace }>('/api/ws/ai/settings', { method: 'POST', body: JSON.stringify(input) });
      useWorkspaceStore.setState({ workspace: next });
      void refreshAiStatus();
      toast.success(done);
    } catch (err) {
      toast.error(err, 'Could not save the AI settings.');
    } finally {
      setBusy(false);
    }
  };

  const parsed = {
    userMonthlyTokens: Number(draft.user),
    workspaceMonthlyTokens: Number(draft.workspace),
    perMinute: Number(draft.perMinute),
  };
  const valid = Object.values(parsed).every((n) => Number.isInteger(n) && n >= 0);
  const dirty = parsed.userMonthlyTokens !== limits.userMonthlyTokens || parsed.workspaceMonthlyTokens !== limits.workspaceMonthlyTokens || parsed.perMinute !== limits.perMinute;

  if (!workspace) return null;
  const enabled = settings?.aiEnabled !== false;
  const nameOf = (uid: string) => members.find((m) => m.uid === uid)?.displayName || members.find((m) => m.uid === uid)?.email || 'Former member';
  const maxMember = Math.max(1, ...(report?.byMember ?? []).map(tokensOf));
  const historyAll = report ? [{ month: report.month, ...report.total }, ...report.history] : [];
  const maxMonth = Math.max(1, ...historyAll.map(tokensOf));

  return (
    <section className="card mt-4 p-5" aria-labelledby="ws-ai-settings">
      <div className="flex items-center gap-3">
        <Sparkles className="h-4 w-4 text-fg-muted" />
        <h2 id="ws-ai-settings" className="text-sm font-semibold text-fg">AI</h2>
        <span className="ml-auto flex items-center gap-2 text-[13px] text-fg-muted">
          {enabled ? 'On' : 'Off'}
          <Toggle checked={enabled} disabled={busy} label="AI for this workspace" onChange={(v) => void save({ aiEnabled: v }, v ? 'AI turned on.' : 'AI turned off.')} />
        </span>
      </div>
      <p className="hint mt-1">
        Writing help, autofill, generation and smart search run on Gemini. Content goes to the model only for pages the person can view, never for pages marked “AI excluded”, and never from teamspaces with AI off.
      </p>
      {status && !status.configured && (
        <p className="alert alert-warning mt-3 text-[13px]">No Gemini API key is set on the server, so AI features stay hidden until one is added.</p>
      )}

      <h3 className="mt-5 text-[13px] font-semibold text-fg">Limits</h3>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <label className="text-[12px] text-fg-muted">
          Tokens per member / month
          <input className="input mt-1" inputMode="numeric" value={draft.user} onChange={(e) => setDraft({ ...draft, user: e.target.value.replace(/[^\d]/g, '') })} />
        </label>
        <label className="text-[12px] text-fg-muted">
          Tokens for the workspace / month
          <input className="input mt-1" inputMode="numeric" value={draft.workspace} onChange={(e) => setDraft({ ...draft, workspace: e.target.value.replace(/[^\d]/g, '') })} />
        </label>
        <label className="text-[12px] text-fg-muted">
          Requests per member / minute
          <input className="input mt-1" inputMode="numeric" value={draft.perMinute} onChange={(e) => setDraft({ ...draft, perMinute: e.target.value.replace(/[^\d]/g, '') })} />
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" className="btn btn-secondary btn-sm" disabled={!dirty || !valid || busy} onClick={() => void save({ aiLimits: parsed }, 'AI limits saved.')}>
          Save limits
        </button>
        <span className="text-[12px] text-fg-subtle">Limits reset on the 1st of each month ({settings?.timezone || 'Africa/Lagos'}). 0 turns AI off for members.</span>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h3 className="text-[13px] font-semibold text-fg">Usage</h3>
        {loadingReport && <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-subtle" />}
        {historyAll.length > 0 && (
          <select className="input ml-auto h-8 w-auto py-0 text-[13px]" aria-label="Month" value={report?.month ?? ''} onChange={(e) => setMonth(e.target.value)}>
            {historyAll.map((h) => (
              <option key={h.month} value={h.month}>
                {monthLabel(h.month)}
              </option>
            ))}
          </select>
        )}
      </div>
      {report && (
        <>
          <dl className="mt-3 grid grid-cols-3 gap-3">
            <Stat label="Requests" value={report.total.requests.toLocaleString()} />
            <Stat label="Tokens" value={fmtTokens(tokensOf(report.total))} sub={`of ${fmtTokens(limits.workspaceMonthlyTokens)}`} />
            <Stat label="Estimated cost" value={fmtUsd(report.total.costUsd)} sub="USD, estimate" />
          </dl>

          <div className="mt-5 grid gap-6 sm:grid-cols-2">
            <div>
              <h4 className="text-[12px] font-medium uppercase tracking-wider text-fg-subtle">By member</h4>
              {report.byMember.length === 0 ? (
                <p className="mt-2 text-[13px] text-fg-muted">No AI use this month.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {report.byMember.map((m) => (
                    <li key={m.uid} className="text-[13px]">
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-fg">{nameOf(m.uid)}</span>
                        <span className="tabular-nums text-fg-muted">{fmtTokens(tokensOf(m))}</span>
                        <span className="w-14 text-right tabular-nums text-fg-subtle">{fmtUsd(m.costUsd)}</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-surface-3">
                        <div className="h-1.5 rounded-full bg-accent" style={{ width: `${(tokensOf(m) / maxMember) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h4 className="text-[12px] font-medium uppercase tracking-wider text-fg-subtle">By feature</h4>
              {report.byFeature.length === 0 ? (
                <p className="mt-2 text-[13px] text-fg-muted">Nothing yet.</p>
              ) : (
                <table className="mt-2 w-full text-[13px]">
                  <tbody>
                    {report.byFeature.map((f) => (
                      <tr key={f.feature} className="border-b border-line last:border-0">
                        <td className="py-1.5 text-fg">{FEATURE_LABEL[f.feature] ?? f.feature}</td>
                        <td className="py-1.5 text-right tabular-nums text-fg-muted">{f.requests.toLocaleString()} req</td>
                        <td className="py-1.5 text-right tabular-nums text-fg-muted">{fmtTokens(tokensOf(f))}</td>
                        <td className="py-1.5 text-right tabular-nums text-fg-subtle">{fmtUsd(f.costUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <h4 className="mt-6 text-[12px] font-medium uppercase tracking-wider text-fg-subtle">Previous months</h4>
          <ul className="mt-2 space-y-1.5">
            {historyAll.map((h) => (
              <li key={h.month} className="flex items-center gap-3 text-[13px]">
                <span className="w-20 shrink-0 text-fg-muted">{monthLabel(h.month)}</span>
                <span className="h-1.5 flex-1 rounded-full bg-surface-3">
                  <span className="block h-1.5 rounded-full bg-accent/70" style={{ width: `${(tokensOf(h) / maxMonth) * 100}%` }} />
                </span>
                <span className="w-14 text-right tabular-nums text-fg-muted">{fmtTokens(tokensOf(h))}</span>
                <span className="w-16 text-right tabular-nums text-fg-subtle">{fmtUsd(h.costUsd)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] text-fg-subtle">Costs are estimates from published per-token prices, not a bill.</p>
        </>
      )}
      <h3 className="mt-5 text-[13px] font-semibold text-fg">Ask AI search index</h3>
      <p className="mt-1 text-[12px] text-fg-muted">
        Pages are indexed a few minutes after they change. Rebuild after changing the embedding model, or to include pages written before AI was set up.
      </p>
      <div className="mt-2">
        <RebuildIndexButton />
      </div>
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-line p-3">
      <dt className="text-[11px] uppercase tracking-wider text-fg-subtle">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums text-fg">{value}</dd>
      {sub && <dd className="text-[11px] text-fg-subtle">{sub}</dd>}
    </div>
  );
}
