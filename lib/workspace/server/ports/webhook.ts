/**
 * Outbound webhooks for automations, hardened against SSRF:
 *  - https only, no credentials in the URL;
 *  - the host is resolved and *every* address must be public (no loopback, private,
 *    link-local / cloud metadata, CGNAT, multicast, documentation or reserved ranges, for
 *    IPv4 and IPv6 including v4-mapped / NAT64 forms). The check runs inside the socket's
 *    DNS lookup, so the address connected to is the address checked (no DNS-rebinding gap);
 *  - redirects are not followed; 5 s hard timeout; request body ≤ 256 KB; at most 64 KB of
 *    the response is read.
 *
 * No `server-only` import: the Cloud Functions bundle uses this file too.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { OutboundWebhookPort } from '../../core/ports';

export const WEBHOOK_TIMEOUT_MS = 5000;
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;

export class WebhookError extends Error {}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isBlockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Expand an IPv6 address to 8 16-bit groups (handles `::` and a trailing dotted IPv4). */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    addr = addr.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = addr.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  if (addr.includes('::') ? h.length + t.length > 7 : h.length !== 8) return null;
  const groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t].map((g) => parseInt(g || '0', 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isBlockedV6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedV4(embeddedV4()); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b) return isBlockedV4(embeddedV4()); // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard
  if (g[0] === 0x2002) return isBlockedV4(`${g[1] >> 8}.${g[1] & 0xff}.${g[2] >> 8}.${g[2] & 0xff}`); // 6to4
  return false;
}

/** True for addresses an outbound webhook must never reach. */
export function isBlockedAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedV4(ip);
  if (kind === 6) return isBlockedV6(ip);
  return true;
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet'];

/** Synchronous URL checks (also used by the API when an automation is saved). Null when OK. */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'Enter a full URL starting with https://';
  }
  if (url.protocol !== 'https:') return 'Webhook URLs must use https://';
  if (url.username || url.password) return 'Webhook URLs can’t contain a username or password.';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)) || host === 'metadata' || host === 'metadata.google.internal') {
    return 'That address is private and can’t receive webhooks.';
  }
  if (isIP(host) && isBlockedAddress(host)) return 'That address is private and can’t receive webhooks.';
  if (raw.length > 2000) return 'That URL is too long.';
  return null;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** dns.lookup replacement that refuses blocked addresses (runs for every connection). */
function safeLookup(hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void {
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isBlockedAddress(a.address))) {
      const e = new WebhookError('That address is private and can’t receive webhooks.') as NodeJS.ErrnoException;
      e.code = 'EBLOCKED';
      return callback(e, []);
    }
    if (typeof options === 'object' && options?.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

/** POST JSON to a public https URL. Resolves with the status; throws WebhookError on refusal / network failure. */
export function postWebhook(rawUrl: string, body: unknown): Promise<{ status: number }> {
  const problem = webhookUrlProblem(rawUrl);
  if (problem) return Promise.reject(new WebhookError(problem));
  const url = new URL(rawUrl);
  const payload = Buffer.from(JSON.stringify(body ?? null));
  if (payload.byteLength > MAX_WEBHOOK_BODY_BYTES) return Promise.reject(new WebhookError('The webhook body is too large (max 256 KB).'));

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = httpsRequest(
      {
        protocol: 'https:',
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(payload.byteLength),
          'user-agent': 'MustardWorkspace-Automations/1.0',
        },
        lookup: safeLookup as never, // node's overloaded LookupFunction type; safeLookup handles both forms.
        timeout: WEBHOOK_TIMEOUT_MS,
        agent: false,
      },
      (res) => {
        const status = res.statusCode || 0;
        let read = 0;
        res.on('data', (chunk: Buffer) => {
          read += chunk.byteLength;
          if (read > MAX_RESPONSE_BYTES) res.destroy();
        });
        const finish = () =>
          done(() => {
            if (status >= 300 && status < 400) reject(new WebhookError(`The webhook answered with a redirect (HTTP ${status}); redirects aren’t followed.`));
            else resolve({ status });
          });
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', finish);
      }
    );
    const timer = setTimeout(() => {
      req.destroy(new WebhookError('The webhook didn’t answer within 5 seconds.'));
    }, WEBHOOK_TIMEOUT_MS);
    req.on('timeout', () => req.destroy(new WebhookError('The webhook didn’t answer within 5 seconds.')));
    req.on('error', (err) =>
      done(() => reject(err instanceof WebhookError ? err : new WebhookError(`The webhook couldn’t be reached (${(err as NodeJS.ErrnoException).code || err.message}).`)))
    );
    req.end(payload);
  });
}

export const webhookPort: OutboundWebhookPort = { post: postWebhook };
