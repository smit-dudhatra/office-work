import {
    API_PREFIX,
    type ApiError,
    type Bar,
    type BarsQuery,
    type BrokerId,
    type HealthResponse,
    type SymbolDetails,
    type SymbolRow,
} from '@charting/shared';

/** A non-2xx answer from backend-engine, with its ApiError body when it sent one. */
export class ApiRequestError extends Error {
    override readonly name = 'ApiRequestError';
    readonly status: number;
    readonly body: ApiError | null;

    constructor(status: number, body: ApiError | null, path: string) {
        super(body?.error ?? `HTTP ${status} for ${path}`);
        this.status = status;
        this.body = body;
    }

    /** Worth retrying: the backend or the broker behind it had a transient problem. */
    get transient(): boolean {
        return this.status >= 500 || this.status === 429;
    }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${API_PREFIX}${path}`, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!response.ok) {
        const body = await response.json().catch(() => null) as ApiError | null;
        throw new ApiRequestError(response.status, body, path);
    }
    return response.json() as Promise<T>;
}

const enc = encodeURIComponent;

export const api = {
    health: (signal?: AbortSignal) => getJson<HealthResponse>('/health', signal),
    symbols: (broker: BrokerId) => getJson<SymbolRow[]>(`/brokers/${enc(broker)}/symbols`),
    symbol: (broker: BrokerId, ticker: string) => getJson<SymbolDetails>(`/brokers/${enc(broker)}/symbols/${enc(ticker)}`),
    bars: (broker: BrokerId, query: BarsQuery) => {
        const params = new URLSearchParams({ ticker: query.ticker, timeframe: query.timeframe });
        for (const key of ['from', 'to', 'limit'] as const) {
            const value = query[key];
            if (value !== undefined) params.set(key, String(Math.round(value)));
        }
        return getJson<Bar[]>(`/brokers/${enc(broker)}/bars?${params}`);
    },
};

/** Retry network failures and transient backend errors: 0.5 s, then 1.5 s. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (error) {
            const transient = !(error instanceof ApiRequestError) || error.transient;
            if (attempt >= attempts || !transient) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * 3 ** (attempt - 1)));
        }
    }
}
