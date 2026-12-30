import { NextResponse } from 'next/server';
import { runInboundWebhook } from '@/lib/workspace/server/automations';

type Params = { params: Promise<{ automationId: string }> };

/**
 * POST /api/hooks/automations/{automationId}?secret=… (or header `x-webhook-secret`):
 * public "webhook received" trigger. The JSON body (≤ 64 KB) is passed to the run, where
 * add_page actions map its keys onto properties and templates can use {{body.field}}.
 *
 * Every failure — unknown automation, wrong secret, disabled, not a webhook trigger, bad
 * body — gets the same 404, so the endpoint never reveals whether an automation exists.
 * Rate-limited per server instance, per client IP and per automation.
 */

const MAX_BODY_BYTES = 64 * 1024;
const WINDOW_MS = 60_000;
const LIMIT_PER_IP = 60;
const LIMIT_PER_AUTOMATION = 120;
const FAILURES_PER_IP = 10;

const buckets = new Map<string, { count: number; resetAt: number }>();

function hit(key: string, limit: number, now = Date.now()): boolean {
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return true;
  }
  b.count++;
  return b.count <= limit;
}

const over = (key: string, limit: number) => (buckets.get(key)?.count ?? 0) >= limit && (buckets.get(key)?.resetAt ?? 0) > Date.now();

function clientIp(request: Request): string {
  return (
    request.headers.get('x-nf-client-connection-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}

const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404 });
const tooMany = () => NextResponse.json({ error: 'Too many requests. Try again in a minute.' }, { status: 429, headers: { 'Retry-After': '60' } });

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get('content-length') || '0');
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return { value: parsed };
  } catch {
    return null;
  }
}

export async function POST(request: Request, { params }: Params) {
  const { automationId } = await params;
  const ip = clientIp(request);
  if (over(`fail:${ip}`, FAILURES_PER_IP)) return tooMany();
  if (!hit(`ip:${ip}`, LIMIT_PER_IP) || !hit(`auto:${automationId}`, LIMIT_PER_AUTOMATION)) return tooMany();

  const url = new URL(request.url);
  const secret = request.headers.get('x-webhook-secret') || url.searchParams.get('secret');
  const body = await readBody(request);
  try {
    const ran = body !== null && secret ? await runInboundWebhook(automationId, secret, body, url.origin) : false;
    if (!ran) {
      hit(`fail:${ip}`, FAILURES_PER_IP);
      return notFound();
    }
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (err) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'hooks.automation', message: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
