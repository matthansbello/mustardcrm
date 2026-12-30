import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Tracking links are signed so they can't be forged: without a signature, anyone could log
 * fake opens/clicks for any org, or use /api/track/click as an open redirect on our domain.
 * The key is derived from TOKEN_ENCRYPTION_KEY (already set wherever emails are sent).
 * Must match signTracking() in functions/src/index.ts.
 */
function trackingKey(): Buffer | null {
  const secret = process.env.TOKEN_ENCRYPTION_KEY;
  return secret ? createHash('sha256').update(`mustard-tracking:${secret}`).digest() : null;
}

export function signTracking(eventId: string, target: string): string {
  const key = trackingKey();
  return key ? createHmac('sha256', key).update(`${eventId}\n${target}`).digest('base64url').slice(0, 32) : '';
}

export function trackingSignatureValid(eventId: string, target: string, sig: string | null | undefined): boolean {
  const expected = signTracking(eventId, target);
  if (!expected || !sig || sig.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

/** True when new sends carry signed links (the sent event records it as `signedLinks`). */
export const TRACKING_SIGNING_ENABLED = () => trackingKey() !== null;

/**
 * Adds open/click tracking to an email body (used for every provider).
 * Plain-text bodies are converted to HTML line breaks first.
 */
export interface TrackingOptions {
  bodyHtml: string;
  eventId: string;
  orgId?: string;
  sequenceId?: string;
  contactId?: string;
  baseUrl?: string;
}

/**
 * Turn bare URLs typed into a plain-text step ("See https://acme.io/demo") into links, so they
 * are clickable everywhere and get click tracking. URLs already inside an <a href> are left alone.
 */
export function linkifyPlainText(text: string): string {
  return text.replace(/(^|[\s(])(https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?])/g, (_, lead, url) => `${lead}<a href="${url}">${url}</a>`);
}

export function buildTrackedHtml(options: TrackingOptions): string {
  const { bodyHtml, eventId, orgId, sequenceId, contactId } = options;
  const baseUrl = (options.baseUrl || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');

  const trackingParams = new URLSearchParams({ eventId });
  if (orgId) trackingParams.set('orgId', orgId);
  if (sequenceId) trackingParams.set('sequenceId', sequenceId);
  if (contactId) trackingParams.set('contactId', contactId);

  const pixelParams = new URLSearchParams(trackingParams);
  const openSig = signTracking(eventId, 'open');
  if (openSig) pixelParams.set('sig', openSig);
  const pixel = `<img src="${baseUrl}/api/track/open?${pixelParams.toString()}" alt="" width="1" height="1" style="display:none;" />`;

  // Builder bodies are plain text (maybe with an inline <a> link): keep their line breaks and
  // turn bare URLs into links. Only bodies with real layout markup are treated as finished HTML.
  const isLayoutHtml = /<(p|div|br|table|ul|ol|li|h[1-6]|html|body)\b/i.test(bodyHtml);
  const body = isLayoutHtml ? bodyHtml : linkifyPlainText(bodyHtml).replace(/\r?\n/g, '<br/>');

  const html = body.replace(/href="(https?:\/\/[^"]+)"/g, (_, targetUrl) => {
    const clickParams = new URLSearchParams(trackingParams);
    clickParams.set('targetUrl', targetUrl);
    const sig = signTracking(eventId, targetUrl);
    if (sig) clickParams.set('sig', sig);
    return `href="${baseUrl}/api/track/click?${clickParams.toString()}"`;
  });
  return `${html}\n${pixel}`;
}
