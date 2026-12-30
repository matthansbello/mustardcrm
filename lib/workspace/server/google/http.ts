/**
 * Minimal Google REST client on top of `fetch` (no googleapis dependency), so the same code
 * runs in Next.js route handlers and in the bundled Cloud Functions (functions-workspace has
 * no googleapis). Framework-free: no `server-only`, no `@/` imports.
 */

/** A failed Google API call. `reason` is Google's machine-readable reason when it gave one. */
export class GoogleApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public reason?: string
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

export interface GoogleRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** OAuth access token (Bearer). */
  token?: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** JSON body (serialised) unless `rawBody` is given. */
  json?: unknown;
  rawBody?: RequestInit['body'];
  headers?: Record<string, string>;
  /** Abort after this many ms (default 20 s). */
  timeoutMs?: number;
}

export function withQuery(url: string, query?: GoogleRequest['query']): string {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  return u.toString();
}

async function send(url: string, req: GoogleRequest): Promise<Response> {
  const headers: Record<string, string> = { ...(req.headers || {}) };
  if (req.token) headers.Authorization = `Bearer ${req.token}`;
  let body: RequestInit['body'] = req.rawBody;
  if (req.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(req.json);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 20_000);
  try {
    return await fetch(withQuery(url, req.query), { method: req.method || (body ? 'POST' : 'GET'), headers, body, signal: controller.signal });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw new GoogleApiError(504, 'Google took too long to answer. Try again.', 'timeout');
    throw new GoogleApiError(502, 'Could not reach Google. Try again.', 'network');
  } finally {
    clearTimeout(timer);
  }
}

/** Turn a Google error body (several shapes) into a GoogleApiError. */
export async function toGoogleError(res: Response): Promise<GoogleApiError> {
  let message = `Google returned ${res.status}.`;
  let reason: string | undefined;
  try {
    const data = (await res.json()) as {
      error?: string | { message?: string; status?: string; errors?: { reason?: string; message?: string }[] };
      error_description?: string;
    };
    if (typeof data.error === 'string') {
      // OAuth endpoints: { error: 'invalid_grant', error_description: '…' }
      reason = data.error;
      message = data.error_description || data.error;
    } else if (data.error) {
      reason = data.error.errors?.[0]?.reason || data.error.status;
      message = data.error.message || data.error.errors?.[0]?.message || message;
    }
  } catch {
    // Non-JSON body: keep the generic message.
  }
  return new GoogleApiError(res.status, message, reason);
}

/** JSON request; throws GoogleApiError on non-2xx. 204 resolves to `undefined`. */
export async function googleJson<T>(url: string, req: GoogleRequest = {}): Promise<T> {
  const res = await send(url, req);
  if (!res.ok) throw await toGoogleError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Raw bytes (exports, image downloads). */
export async function googleBytes(url: string, req: GoogleRequest = {}): Promise<{ bytes: Uint8Array; contentType: string }> {
  const res = await send(url, req);
  if (!res.ok) throw await toGoogleError(res);
  return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type') || 'application/octet-stream' };
}

/** Form-encoded POST (OAuth token / revoke endpoints). */
export async function googleForm<T>(url: string, form: Record<string, string>, timeoutMs?: number): Promise<T> {
  return googleJson<T>(url, {
    method: 'POST',
    rawBody: new URLSearchParams(form).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeoutMs,
  });
}

export const isNotFound = (err: unknown) => err instanceof GoogleApiError && (err.status === 404 || err.status === 410);
