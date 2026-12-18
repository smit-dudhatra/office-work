import type { Bar, BrokerId, FeedState } from '@charting/shared';
import type { Instrument } from '../instruments/instrument.ts';

/** A candle interval a broker serves natively. Everything else is aggregated by HistoryService. */
export type NativeInterval =
    | { unit: 'minute'; count: number }
    | { unit: 'day' }
    | { unit: 'week' }
    | { unit: 'month' };

/** One trade/price update. `dayVolume` is the cumulative volume traded today, when the feed has it. */
export interface Tick {
    time: number;
    price: number;
    dayVolume?: number;
}

export type TickListener = (tick: Tick) => void;

/** Live ticks for many instruments over one broker connection. */
export interface TickFeed {
    /** Start ticks for `instrument`. Ref-counted per instrument; returns the release function. */
    subscribe(instrument: Instrument, listener: TickListener): () => void;
    readonly state: FeedState;
    close(): void;
}

/**
 * The contract every broker implements. Keep adapters THIN: authentication, the instrument
 * master, raw candles and raw ticks. Chunking, aggregation, bar timing and live candle
 * building are shared (HistoryService, LiveHub) so all brokers behave the same.
 */
export interface BrokerAdapter {
    readonly id: BrokerId;
    readonly displayName: string;
    readonly feed: TickFeed;

    /** Check credentials and log in. Throw BrokerConfigError when credentials are missing. */
    start(): Promise<void>;
    /** Download (daily-cached) and normalize the instrument master. Called again periodically. */
    loadInstruments(): Promise<Instrument[]>;

    supports(native: NativeInterval): boolean;
    /** Longest window one candle request may span for `native`, in ms. */
    maxSpanMs(native: NativeInterval): number;
    /** Oldest data the broker serves for `native`, epoch ms. */
    earliestMs(native: NativeInterval): number;
    /**
     * Candles whose open time lies in `[from, to]`, ascending, in Vela's stamping (intraday open
     * times; daily/weekly/monthly bars at 00:00 UTC of their IST date). May include today's
     * forming candle. Throws UpstreamError on broker failures.
     */
    fetchCandles(instrument: Instrument, native: NativeInterval, from: number, to: number): Promise<Bar[]>;

    stop(): Promise<void>;
}

/** Credentials are missing: the broker is DISABLED, not failed. The message names the env vars. */
export class BrokerConfigError extends Error {
    override readonly name = 'BrokerConfigError';
}

/** Startup failed. `retryable: false` for rejected credentials, where retrying could lock the account. */
export class BrokerStartError extends Error {
    override readonly name = 'BrokerStartError';
    readonly retryable: boolean;

    constructor(message: string, retryable: boolean, cause?: unknown) {
        super(message, cause === undefined ? undefined : { cause });
        this.retryable = retryable;
    }
}
