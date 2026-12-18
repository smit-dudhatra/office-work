import {
    type BrokerStatus,
    type InstrumentKind,
    SUPPORTED_TIMEFRAMES,
    type SymbolDetails,
} from '@charting/shared';
import {
    type BarRange,
    type DataProvider,
    DataUnavailableError,
    type OHLCV,
    type ProviderInfo,
    type SymbolDescriptor,
    type SymbolInfo,
} from '@luxalgo/vela';
import { ApiRequestError, api, withRetry } from './api.ts';
import type { StreamClient } from './stream-client.ts';

/** Vela/Pine `syminfo.type` vocabulary. */
const VELA_TYPE: Record<InstrumentKind, string> = { index: 'index', equity: 'stock', future: 'futures', option: 'option' };

/**
 * One Vela data provider per backend broker, registered under the broker id. That makes
 * `UPSTOX:NIFTY` / `ANGEL:NIFTY` pick a broker explicitly, while `NSE:NIFTY` (a listing
 * prefix every broker declares) goes to the first registered, i.e. the backend's priority order.
 *
 * Stateless by design (Vela's rule): ticker and timeframe come from each call's arguments.
 */
export class BackendProvider implements DataProvider {
    private readonly broker: Pick<BrokerStatus, 'id' | 'displayName'>;
    private readonly stream: StreamClient;

    constructor(broker: Pick<BrokerStatus, 'id' | 'displayName'>, stream: StreamClient) {
        this.broker = broker;
        this.stream = stream;
    }

    info(): ProviderInfo {
        return {
            name: this.broker.id,
            displayName: this.broker.displayName,
            requiresApiKey: false,
            supportedTimeframes: SUPPORTED_TIMEFRAMES,
            capabilities: { enumerate: true, stream: true, symbolInfo: true },
        };
    }

    /** Vela indexes this once per registration, so transient failures are retried here. */
    async listSymbols(): Promise<SymbolDescriptor[]> {
        const rows = await withRetry(() => api.symbols(this.broker.id), 5);
        return rows.map((row) => ({ ticker: row.ticker, description: row.description, type: VELA_TYPE[row.kind], prefix: row.exchange }));
    }

    async getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
        try {
            return toSymbolInfo(this.broker.id, await withRetry(() => api.symbol(this.broker.id, ticker)));
        } catch (error) {
            if (error instanceof ApiRequestError && error.status === 404) return undefined;
            throw error;
        }
    }

    async getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
        try {
            return await withRetry(() => api.bars(this.broker.id, {
                ticker,
                timeframe,
                ...(range.from === undefined ? {} : { from: range.from }),
                ...(range.to === undefined ? {} : { to: range.to }),
                ...(range.limit === undefined ? {} : { limit: range.limit }),
            }));
        } catch (error) {
            const body = error instanceof ApiRequestError ? error.body : null;
            if (body?.code === 'unsupported_timeframe') {
                // A permanent refusal: Vela stops asking and the workspace falls back to `default`.
                throw new DataUnavailableError({
                    reason: 'timeframe',
                    symbol: ticker,
                    timeframe,
                    ...(body.finest ? { finest: body.finest } : {}),
                    ...(body.default ? { default: body.default } : {}),
                });
            }
            throw error;
        }
    }

    subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): () => void {
        return this.stream.subscribe(this.broker.id, ticker, timeframe, onBar);
    }
}

/**
 * Vela reads the typed keys (timezone, session, timeframes, volume); Pine receives the whole
 * record as `syminfo.*`, so name the rest the way Pine does. Vela synthesizes nothing here:
 * without `tickerid`, `request.security(syminfo.tickerid, …)` has no symbol and returns na.
 */
function toSymbolInfo(broker: string, details: SymbolDetails): SymbolInfo {
    const decimals = (String(details.tickSize).split('.')[1] ?? '').length;
    const pricescale = 10 ** decimals;
    return {
        ticker: details.ticker,
        // PROVIDER:TICKER, not NSE:TICKER: keeps request.security on the chart's own broker.
        tickerid: `${broker.toUpperCase()}:${details.ticker}`,
        prefix: details.exchange,
        description: details.description,
        type: VELA_TYPE[details.kind],
        currency: details.currency,
        timezone: details.timezone,
        session: details.session,
        mintick: details.tickSize,
        pricescale,
        minmove: Math.round(details.tickSize * pricescale),
        timeframes: { finest: '1' },
        volume: details.hasVolume,
        // Pine syminfo extras.
        root: details.underlying ?? details.ticker,
        ...(details.expiry ? { expiration_date: Date.parse(`${details.expiry}T10:00:00Z`) } : {}),
    };
}
