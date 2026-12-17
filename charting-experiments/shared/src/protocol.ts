/**
 * The wire contract between backend-engine and frontend. Both sides import these types;
 * change them here first, then both ends.
 *
 * REST (JSON):
 *   GET /api/health                                  -> HealthResponse
 *   GET /api/brokers/:broker/symbols                 -> SymbolRow[]       (the listed universe)
 *   GET /api/brokers/:broker/symbols/:ticker         -> SymbolDetails     (any known ticker)
 *   GET /api/brokers/:broker/bars?ticker&timeframe&from&to&limit -> Bar[]
 *   Errors: non-2xx with ApiError.
 *
 * WebSocket /api/stream (JSON text frames): ClientMessage up, ServerMessage down.
 */
import type { Bar } from './bars.ts';
import type { Exchange, InstrumentKind, OptionType } from './market.ts';

export const API_PREFIX = '/api';
export const STREAM_PATH = '/api/stream';

/** A broker adapter id, e.g. `upstox`, `angel`, `demo`. Also the Vela provider name. */
export type BrokerId = string;

export type BrokerState = 'starting' | 'ready' | 'error' | 'disabled';
export type FeedState = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface BrokerStatus {
    id: BrokerId;
    displayName: string;
    state: BrokerState;
    /** Why the broker is not ready (missing credentials, login failure, …). Never contains secrets. */
    message?: string;
    /** Instruments known to the broker (all of them, not just the listed universe). */
    instruments: number;
    /** Instruments offered to the chart's symbol search. */
    listed: number;
    feed: FeedState;
}

export interface HealthResponse {
    ok: true;
    startedAt: number;
    /** Ready brokers first, in the configured priority order. */
    brokers: BrokerStatus[];
}

/** One row of the symbol search. `ticker` is broker-neutral: the same instrument has the same ticker on every broker. */
export interface SymbolRow {
    ticker: string;
    exchange: Exchange;
    kind: InstrumentKind;
    description: string;
}

export interface SymbolDetails extends SymbolRow {
    /** Smallest price step in rupees. */
    tickSize: number;
    lotSize: number;
    underlying?: string;
    /** `YYYY-MM-DD` (IST) for futures and options. */
    expiry?: string;
    strike?: number;
    optionType?: OptionType;
    currency: 'INR';
    timezone: string;
    /** Regular hours, Vela's `HHMM-HHMM` form in `timezone`. */
    session: string;
    /** False for indices, which have no traded volume. */
    hasVolume: boolean;
}

export interface BarsQuery {
    ticker: string;
    timeframe: string;
    from?: number;
    to?: number;
    limit?: number;
}

export type ApiErrorCode =
    | 'bad_request'
    | 'unknown_broker'
    | 'broker_unavailable'
    | 'unknown_symbol'
    | 'unsupported_timeframe'
    | 'upstream'
    | 'not_found'
    | 'internal';

export interface ApiError {
    error: string;
    code: ApiErrorCode;
    /** For `unsupported_timeframe`: hints Vela uses to fall back (`DataUnavailableError`). */
    finest?: string;
    default?: string;
}

export type ClientMessage =
    | { type: 'subscribe'; id: string; broker: BrokerId; ticker: string; timeframe: string }
    | { type: 'unsubscribe'; id: string };

export type ServerMessage =
    /** The forming candle (or a freshly closed one) for subscription `id`. */
    | { type: 'bar'; id: string; bar: Bar }
    | { type: 'error'; id?: string; message: string };

/** Max bars one `/bars` request may ask for. */
export const MAX_BARS_PER_REQUEST = 20_000;
/** Default `limit` when a `/bars` request names neither `from` nor `limit`. */
export const DEFAULT_BARS_LIMIT = 1_000;

/** Validate an untrusted WebSocket frame from the browser. */
export function parseClientMessage(raw: string): ClientMessage | null {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const msg = value as Record<string, unknown>;
    const id = msg['id'];
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
        return null;
    }
    if (msg['type'] === 'unsubscribe') {
        return { type: 'unsubscribe', id };
    }
    const { broker, ticker, timeframe } = msg;
    if (msg['type'] === 'subscribe' && isShortString(broker) && isShortString(ticker) && isShortString(timeframe)) {
        return { type: 'subscribe', id, broker, ticker, timeframe };
    }
    return null;
}

function isShortString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 64;
}
