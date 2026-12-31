'use client';
/**
 * "Write a formula from plain English" (notionprd.md §9.2.4), shown inside the formula editor.
 * Contract between the formula editor (which renders this) and the AI features (which own
 * the implementation): the helper only calls `onInsert` with an expression that already
 * passed the formula type checker on the server (POST /api/ws/ai/generate/formula, which
 * retries once with the checker's error and never returns an unchecked expression).
 */
import React, { useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { aiErrorMessage } from '@/lib/workspace/client/aiApi';
import { aiGenerateApi } from '@/lib/workspace/client/aiGenerateApi';
import { refreshAiStatus, useAiStatus } from '@/lib/workspace/client/aiStatus';

export interface AiFormulaPromptProps {
  databaseId: string;
  /** The formula property being edited (excluded from the properties the model may reference). */
  propertyId: string | null;
  /** Called with a type-checked expression. */
  onInsert: (expression: string) => void;
}

export function AiFormulaPrompt({ databaseId, propertyId, onInsert }: AiFormulaPromptProps) {
  const status = useAiStatus();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ expression: string; explanation: string } | null>(null);

  if (!status?.available) return null;

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-sm mt-2 text-fg-muted" onClick={() => setOpen(true)}>
        <Sparkles className="h-3.5 w-3.5 text-accent" /> Write with AI
      </button>
    );
  }

  const generate = async () => {
    if (request.trim().length < 3 || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await aiGenerateApi.formula(databaseId, propertyId, request.trim());
      setResult({ expression: res.expression, explanation: res.explanation });
    } catch (err) {
      setError(aiErrorMessage(err));
      void refreshAiStatus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-lg border border-line bg-surface-2 p-2.5">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 shrink-0 text-accent" />
        <input
          className="input h-8 flex-1 text-[13px]"
          autoFocus
          value={request}
          maxLength={1000}
          placeholder="Describe it, e.g. “days left until Due, or Done if Status is complete”"
          aria-label="Describe the formula"
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              void generate();
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || request.trim().length < 3} onClick={() => void generate()}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Generate'}
        </button>
        <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Close AI formula helper" onClick={() => setOpen(false)}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {error && (
        <p className="mt-2 text-[12px] text-rose-300" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-2">
          <code className="block overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-surface-3 px-2 py-1.5 font-mono text-[12px] text-fg">{result.expression}</code>
          {result.explanation && <p className="mt-1 text-[12px] text-fg-muted">{result.explanation}</p>}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                onInsert(result.expression);
                setResult(null);
                setOpen(false);
              }}
            >
              <Check className="h-3.5 w-3.5" /> Use this formula
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void generate()} disabled={busy}>
              Try again
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
