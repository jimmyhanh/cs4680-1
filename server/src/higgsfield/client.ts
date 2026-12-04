/**
 * Higgsfield REST client (server-side only). Contract verified against official docs, 2026-12-04:
 *  - https://docs.higgsfield.ai/docs/authentication.md  (Authorization: Key <id>:<secret>)
 *  - https://docs.higgsfield.ai/docs/concepts/requests.md (submit -> request_id/status_url, statuses)
 *  - https://docs.higgsfield.ai/docs/concepts/idempotency.md (Idempotency-Key header; 422 on mismatch)
 *  - https://docs.higgsfield.ai/docs/concepts/polling.md (2s -> 10s backoff; 401/404 stop; 5xx retry)
 *  - https://docs.higgsfield.ai/docs/concepts/billing-and-retention.md (POST /estimate/<model path>, same
 *    body as the generation request, returns { "usd": "0.094" }; the authenticated account's estimate is
 *    authoritative; failed/nsfw/canceled-while-queued requests are refunded)
 * Not yet exercised against the live API: no credentials or budget are approved.
 */
import { HIGGSFIELD_ORIGIN } from '../config.js';

export type ProviderStatus = 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw' | 'canceled';

export interface SubmitResult {
  requestId: string;
  status: ProviderStatus;
}

export interface StatusResult {
  status: ProviderStatus;
  outputUrls: string[];
  error?: string;
}

/**
 * - safe: the provider certainly did not accept the request (retrying cannot double-charge)
 * - ambiguous: the request may have been accepted; must not be resubmitted automatically
 * - permanent: the request was rejected; retrying with the same body will fail again
 */
export type FailureClass = 'safe' | 'ambiguous' | 'permanent';

export class ProviderError extends Error {
  constructor(
    readonly failure: FailureClass,
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface GenerationProvider {
  readonly mode: 'live' | 'mock' | 'disabled';
  /** Why generation is unavailable (disabled providers only). */
  readonly disabledReason?: string;
  /** Authoritative USD estimate for exactly this request (live providers). Never creates work. */
  estimate?(input: { apiPath: string; body: Record<string, unknown> }): Promise<{ usd: string }>;
  submit(input: { apiPath: string; body: Record<string, unknown>; idempotencyKey: string }): Promise<SubmitResult>;
  status(requestId: string): Promise<StatusResult>;
  cancel(requestId: string): Promise<boolean>;
}

const REQUEST_ID = /^[A-Za-z0-9-]{8,128}$/;
/** A non-negative decimal dollar amount as a string, e.g. "0.094". */
export const USD = /^\d{1,7}(?:\.\d{1,12})?$/;

/**
 * Converts an estimate string to integer USD cents, rounding UP without floating point; any positive
 * amount costs at least 1 cent.
 */
export function usdToCentsCeil(usd: string): number {
  if (!USD.test(usd)) throw new RangeError(`invalid USD amount ${usd}`);
  const [whole, frac = ''] = usd.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return cents + (/[1-9]/.test(frac.slice(2)) ? 1 : 0);
}
/** Relative path of safe segments: no scheme, no leading slash, no dot segments, no query or fragment. */
const SAFE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[a-z0-9][a-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/;
const STATUSES: ProviderStatus[] = ['queued', 'in_progress', 'completed', 'failed', 'nsfw', 'canceled'];
const NOT_CONNECTED_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);

export class DisabledProvider implements GenerationProvider {
  readonly mode = 'disabled' as const;
  constructor(readonly disabledReason: string) {}
  async submit(): Promise<SubmitResult> {
    throw new ProviderError('safe', this.disabledReason);
  }
  async status(): Promise<StatusResult> {
    throw new ProviderError('safe', this.disabledReason);
  }
  async cancel(): Promise<boolean> {
    return false;
  }
}

export class LiveHiggsfieldProvider implements GenerationProvider {
  readonly mode = 'live' as const;
  private readonly origin: string;

  constructor(
    baseUrl: string,
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 30_000,
  ) {
    const url = new URL(baseUrl);
    if (url.origin !== HIGGSFIELD_ORIGIN || (url.pathname !== '/' && url.pathname !== '')) {
      throw new Error(`Higgsfield client only talks to ${HIGGSFIELD_ORIGIN}`);
    }
    this.origin = url.origin;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Authorization: `Key ${this.keyId}:${this.keySecret}`,
      Accept: 'application/json',
      ...extra,
    };
  }

  /**
   * Builds URLs on the official API origin only. Paths must be relative documented model paths
   * or the request endpoints; absolute, protocol-relative, query-bearing or dot-segment paths are
   * refused, so credentials can never be sent to another host.
   */
  private url(pathname: string): string {
    if (!SAFE_PATH.test(pathname)) throw new ProviderError('permanent', `Refusing unsafe API path: ${pathname}`);
    const url = new URL(`${this.origin}/${pathname}`);
    if (url.origin !== this.origin) throw new ProviderError('permanent', 'Refusing to send credentials off the official API origin');
    return url.toString();
  }

  async submit(input: { apiPath: string; body: Record<string, unknown>; idempotencyKey: string }): Promise<SubmitResult> {
    if (!/^[\x21-\x7e]{1,255}$/.test(input.idempotencyKey)) throw new ProviderError('permanent', 'Invalid idempotency key');
    const target = this.url(input.apiPath);
    let res: Response;
    try {
      res = await this.fetchImpl(target, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey }),
        body: JSON.stringify(input.body),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw classifyNetworkError(err, 'submit');
    }
    const payload = await readJson(res);
    if (res.ok) {
      const requestId = typeof payload?.['request_id'] === 'string' ? payload['request_id'] : '';
      if (!REQUEST_ID.test(requestId)) throw new ProviderError('ambiguous', 'Provider accepted the request but returned no valid request_id');
      return { requestId, status: parseStatus(payload?.['status']) ?? 'queued' };
    }
    throw httpError(res.status, payload, 'submit');
  }

  /**
   * POST /estimate/<model path> with the exact generation body. An estimate never creates work, so
   * every failure is 'safe' (or 'permanent' for a refused request): it can be retried without spend.
   */
  async estimate(input: { apiPath: string; body: Record<string, unknown> }): Promise<{ usd: string }> {
    const target = this.url(`estimate/${input.apiPath}`);
    let res: Response;
    try {
      res = await this.fetchImpl(target, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(input.body),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new ProviderError('safe', classifyNetworkError(err, 'estimate').message);
    }
    const payload = await readJson(res);
    if (!res.ok) {
      const e = httpError(res.status, payload, 'estimate');
      throw new ProviderError(e.failure === 'ambiguous' ? 'safe' : e.failure, e.message, res.status);
    }
    const usd = payload?.['usd'];
    if (typeof usd !== 'string' || !USD.test(usd)) throw new ProviderError('safe', 'Provider returned no valid USD estimate');
    return { usd };
  }

  async status(requestId: string): Promise<StatusResult> {
    if (!REQUEST_ID.test(requestId)) throw new ProviderError('permanent', 'Invalid request id');
    const target = this.url(`requests/${encodeURIComponent(requestId)}/status`);
    let res: Response;
    try {
      res = await this.fetchImpl(target, {
        headers: this.headers(),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // A status read never creates work, so network trouble here is always safe to retry.
      const e = classifyNetworkError(err, 'status');
      throw new ProviderError('safe', e.message);
    }
    const payload = await readJson(res);
    if (!res.ok) {
      const e = httpError(res.status, payload, 'status');
      throw new ProviderError(e.failure === 'ambiguous' ? 'safe' : e.failure, e.message, res.status);
    }
    const status = parseStatus(payload?.['status']);
    if (!status) throw new ProviderError('safe', 'Provider returned an unknown status');
    return { status, outputUrls: extractOutputUrls(payload), ...(typeof payload?.['error'] === 'string' ? { error: payload['error'] } : {}) };
  }

  async cancel(requestId: string): Promise<boolean> {
    if (!REQUEST_ID.test(requestId)) return false;
    const target = this.url(`requests/${encodeURIComponent(requestId)}/cancel`);
    try {
      const res = await this.fetchImpl(target, {
        method: 'POST',
        headers: this.headers(),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return res.status === 202;
    } catch {
      return false;
    }
  }
}

function parseStatus(value: unknown): ProviderStatus | undefined {
  return typeof value === 'string' && (STATUSES as string[]).includes(value) ? (value as ProviderStatus) : undefined;
}

/** Completed payloads: images[].url (image), video.url (video), audio.url / audios[].url (audio). */
export function extractOutputUrls(payload: Record<string, unknown> | undefined): string[] {
  if (!payload) return [];
  const urls: string[] = [];
  const push = (v: unknown) => {
    if (v && typeof v === 'object' && typeof (v as { url?: unknown }).url === 'string') urls.push((v as { url: string }).url);
  };
  for (const key of ['images', 'audios']) {
    const list = payload[key];
    if (Array.isArray(list)) list.forEach(push);
  }
  push(payload['video']);
  push(payload['audio']);
  return urls.filter((u) => /^https:\/\//.test(u));
}

async function readJson(res: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const data: unknown = await res.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function httpError(status: number, payload: Record<string, unknown> | undefined, op: string): ProviderError {
  const detail = typeof payload?.['detail'] === 'string' ? payload['detail'] : `HTTP ${status}`;
  const msg = `Higgsfield ${op} failed: ${detail}`;
  if (status === 429) return new ProviderError('safe', `${msg} (rate limited)`, status);
  if (status === 401 || status === 403) return new ProviderError('permanent', `${msg} (check server credentials)`, status);
  if (status >= 400 && status < 500) return new ProviderError('permanent', msg, status);
  // 5xx after the request reached the provider: acceptance is unknown.
  return new ProviderError('ambiguous', msg, status);
}

function classifyNetworkError(err: unknown, op: string): ProviderError {
  const cause = (err as { cause?: { code?: string } })?.cause;
  const code = cause?.code ?? (err as { code?: string })?.code;
  if (code && NOT_CONNECTED_CODES.has(code)) return new ProviderError('safe', `Higgsfield ${op}: could not connect (${code})`);
  const name = (err as { name?: string })?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return new ProviderError('ambiguous', `Higgsfield ${op}: timed out waiting for a response`);
  return new ProviderError('ambiguous', `Higgsfield ${op}: network error (${code ?? name ?? 'unknown'})`);
}
