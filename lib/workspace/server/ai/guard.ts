import 'server-only';
/**
 * Every AI route starts with `requireAi(ctx, feature)` (notionprd.md §9.2 guardrails):
 *  - AI is on for the workspace and a model is configured;
 *  - guests can't use AI (they'd otherwise be able to spend the workspace's budget);
 *  - per-member requests per minute (Firestore counter, so it holds across instances);
 *  - per-member and per-workspace monthly token limits (ws_ai_usage).
 * Then call `guard.record(usage)` after each model call.
 */
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { AiFeature, Workspace } from '@/lib/workspace/shared/types';
import {
  AI_LIMIT_MESSAGE,
  AiUnavailableError,
  aiConfigured,
  aiLimitsOf,
  createAiAccessChecker,
  getAiProvider,
  limitReached,
  readUsage,
  recordAiUsage,
  usageMonth,
  type AiAccessChecker,
  type AiProvider,
  type AiRequest,
  type AiUsage,
} from '@/lib/workspace/core/ai';
import { HttpError, type WsContext } from '../context';

export interface AiGuard {
  provider: AiProvider;
  workspace: Workspace;
  timeZone: string;
  /** Checks pages before their content is sent (permissions, AI exclusion, teamspace switch). */
  access: AiAccessChecker;
  record(usage: AiUsage, feature?: AiFeature): Promise<void>;
}

const RATE_WINDOW_MS = 60_000;

const promptChars = (req: AiRequest) => req.system.length + req.messages.reduce((n, m) => n + m.text.length, 0);

/**
 * Wraps the provider so every call is charged, including calls that fail or are cancelled
 * part-way (charged by estimate: the prompt plus whatever was streamed). Without this, a member
 * could cancel long streams just before they finish and never be charged.
 */
function meteredProvider(p: AiProvider, charge: (u: AiUsage, feature?: AiFeature) => Promise<void>): AiProvider {
  const estimate = (req: AiRequest, outChars: number): AiUsage => ({
    model: `${req.tier}-estimate`,
    inputTokens: Math.ceil(promptChars(req) / 4),
    outputTokens: Math.ceil(outChars / 4),
  });
  const attached = (err: unknown): AiUsage | null => {
    const u = (err as { usage?: unknown })?.usage as AiUsage | undefined;
    return u && typeof u.inputTokens === 'number' ? u : null;
  };
  return {
    name: p.name,
    async generate(req) {
      try {
        const res = await p.generate(req);
        await charge(res.usage);
        return res;
      } catch (err) {
        await charge(attached(err) ?? estimate(req, 0));
        throw err;
      }
    },
    async stream(req, onChunk) {
      let streamed = 0;
      try {
        const res = await p.stream(req, (t) => {
          streamed += t.length;
          onChunk(t);
        });
        await charge(res.usage);
        return res;
      } catch (err) {
        await charge(attached(err) ?? estimate(req, streamed));
        throw err;
      }
    },
    async generateObject(req, schema) {
      try {
        const res = await p.generateObject(req, schema);
        await charge(res.usage);
        return res;
      } catch (err) {
        await charge(attached(err) ?? estimate(req, 0));
        throw err;
      }
    },
    async embed(texts, kind) {
      try {
        const res = await p.embed(texts, kind);
        await charge(res.usage, 'embed');
        return res;
      } catch (err) {
        await charge({ model: 'embedding-estimate', inputTokens: Math.ceil(texts.join('').length / 4), outputTokens: 0 }, 'embed');
        throw err;
      }
    },
    ...(p.generateImage ? { generateImage: p.generateImage.bind(p) } : {}),
  };
}

async function loadWorkspace(ctx: WsContext): Promise<Workspace> {
  const snap = await ctx.db.collection(COLLECTIONS.workspaces).doc(ctx.workspaceId).get();
  if (!snap.exists) throw new HttpError(404, 'Workspace not found.', 'not_found');
  return snap.data() as Workspace;
}

/** Fixed one-minute window per member, in a server-only doc. */
async function takeRateToken(ctx: WsContext, perMinute: number): Promise<boolean> {
  if (perMinute <= 0) return false;
  const ref = ctx.db.collection(COLLECTIONS.aiUsage).doc(`${ctx.workspaceId}_${ctx.uid}_rate`);
  return ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const start = Number(snap.get('windowStart')) || 0;
    const count = Number(snap.get('count')) || 0;
    if (now - start >= RATE_WINDOW_MS) {
      tx.set(ref, { workspaceId: ctx.workspaceId, uid: ctx.uid, windowStart: now, count: 1 });
      return true;
    }
    if (count >= perMinute) return false;
    tx.update(ref, { count: count + 1 });
    return true;
  });
}

/** Workspace-level AI switch and availability, without spending a rate token (for UI state). */
export async function aiStatus(ctx: WsContext) {
  const workspace = await loadWorkspace(ctx);
  const limits = aiLimitsOf(workspace);
  const month = usageMonth(new Date(), workspace.settings?.timezone);
  const usage = await readUsage(ctx.db, ctx.workspaceId, ctx.uid, month);
  return {
    enabled: workspace.settings?.aiEnabled !== false,
    configured: aiConfigured(),
    allowedForRole: ctx.member?.role !== 'guest',
    limits,
    usage,
  };
}

export async function requireAi(ctx: WsContext, feature: AiFeature): Promise<AiGuard> {
  if (!ctx.member || ctx.member.role === 'guest') throw new HttpError(403, 'AI features are for workspace members.', 'ai_forbidden');
  const workspace = await loadWorkspace(ctx);
  if (workspace.settings?.aiEnabled === false) throw new HttpError(403, 'AI is turned off for this workspace.', 'ai_disabled');

  let provider: AiProvider;
  try {
    provider = getAiProvider();
  } catch (err) {
    if (err instanceof AiUnavailableError) throw new HttpError(503, 'AI is not set up yet. An admin needs to add a Gemini API key.', 'ai_unavailable');
    throw err;
  }

  const limits = aiLimitsOf(workspace);
  const timeZone = workspace.settings?.timezone || 'Africa/Lagos';
  const usage = await readUsage(ctx.db, ctx.workspaceId, ctx.uid, usageMonth(new Date(), timeZone));
  const reached = limitReached(usage, limits, true);
  if (reached) throw new HttpError(429, AI_LIMIT_MESSAGE[reached], 'ai_limit');
  if (!(await takeRateToken(ctx, limits.perMinute))) {
    throw new HttpError(429, "You're sending AI requests too quickly. Wait a moment and try again.", 'ai_rate_limited');
  }

  // Each usage object is charged once: the metered provider charges every call, and the
  // features' own guard.record(usage) calls then skip what's already counted.
  const charged = new WeakSet<AiUsage>();
  const record = async (u: AiUsage, f?: AiFeature) => {
    if (charged.has(u)) return;
    charged.add(u);
    await recordAiUsage(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.uid, feature: f ?? feature, usage: u, timeZone }).catch((err) =>
      console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws-ai', label: 'record-usage', requestId: ctx.requestId, message: String(err) }))
    );
  };

  return {
    provider: meteredProvider(provider, record),
    workspace,
    timeZone,
    access: createAiAccessChecker(ctx.db, ctx.principals),
    record,
  };
}
