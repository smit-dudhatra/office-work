/**
 * Small HTTP helpers for broker REST calls: JSON requests with a timeout, retries with
 * backoff, and a per-broker rate limiter.
 *
 * Error messages never include request headers or bodies: those carry tokens, PINs and TOTPs.
 */

export class UpstreamError extends Error {
    override readonly name = 'UpstreamError';
    readonly status: number | undefined;
    readonly retryable: boolean;
    /** Broker-specific error code, when the response had one (Upstox `UDAPI…`, Angel `AG…`/`AB…`). */
    readonly code: string | undefined;

    constructor(message: string, opts: { status?: number; retryable?: boolean; code?: string; cause?: unknown } = {}) {
        super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
        this.status = opts.status;
        this.retryable = opts.retryable ?? false;
        this.code = opts.code;
    }
}

export interface JsonRequest {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
}

export interface JsonResponse {
    status: number;
    body: unknown;
}

/**
 * Send one request and parse the JSON answer. Resolves for any HTTP status (callers read the
 * broker's own error shape); rejects with a retryable UpstreamError on network failure,
 * timeout, or a non-JSON body from a 5xx/429.
 */
export async function requestJson(url: string, req: JsonRequest = {}): Promise<JsonResponse> {
    const { method = 'GET', headers = {}, body, timeoutMs = 20_000 } = req;
    let response: Response;
    try {
        response = await fetch(url, {
            method,
            headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        throw new UpstreamError(`${method} ${redactUrl(url)} failed: ${describe(error)}`, { retryable: true, cause: error });
    }
    const text = await response.text();
    try {
        return { status: response.status, body: text === '' ? null : JSON.parse(text) };
    } catch {
        const retryable = response.status === 429 || response.status >= 500;
        throw new UpstreamError(`${method} ${redactUrl(url)} returned HTTP ${response.status} with a non-JSON body`, {
            status: response.status,
            retryable,
        });
    }
}

/** Retry `fn` while it throws a retryable UpstreamError: 0.5 s, 1.5 s, 4.5 s … */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseDelayMs = 500): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            if (attempt >= attempts || !(error instanceof UpstreamError) || !error.retryable) {
                throw error;
            }
            await sleep(baseDelayMs * 3 ** (attempt - 1));
        }
    }
}

/** Spaces request STARTS at least `minIntervalMs` apart (requests may still overlap in flight). */
export class RateLimiter {
    readonly minIntervalMs: number;
    private nextAt = 0;

    constructor(minIntervalMs: number) {
        this.minIntervalMs = minIntervalMs;
    }

    async run<T>(fn: () => Promise<T>): Promise<T> {
        const now = Date.now();
        const at = Math.max(now, this.nextAt);
        this.nextAt = at + this.minIntervalMs;
        if (at > now) {
            await sleep(at - now);
        }
        return fn();
    }
}

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function describe(error: unknown): string {
    if (error instanceof Error) {
        const cause = error.cause instanceof Error ? ` (${error.cause.message})` : '';
        return `${error.message}${cause}`;
    }
    return String(error);
}

/** Drop query strings: some broker URLs carry one-time codes. */
function redactUrl(url: string): string {
    const q = url.indexOf('?');
    return q === -1 ? url : `${url.slice(0, q)}?…`;
}
