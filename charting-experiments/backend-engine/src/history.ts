import {
    type Bar,
    DAY_MS,
    DEFAULT_BARS_LIMIT,
    MAX_BARS_PER_REQUEST,
    type Timeframe,
    aggregateBars,
    alignFetchStart,
    countAtOrBefore,
    normalizeBars,
    timeframeLabel,
} from '@charting/shared';
import type { BrokerAdapter, NativeInterval } from './brokers/types.ts';
import type { Instrument } from './instruments/instrument.ts';

export interface HistoryRange {
    from?: number;
    to?: number;
    limit?: number;
}

/** Stop paging back after this many requests for one answer. */
const MAX_CHUNKS = 24;
/** Two empty windows in a row mean the instrument has no older data (listing date, data horizon). */
const MAX_EMPTY_CHUNKS = 2;

/**
 * The finest-to-coarsest native interval to fetch for `tf`: `tf` itself when the broker serves
 * it, else the largest divisor it serves (45m from 15m, 2h from 60m), else days for weeks and
 * months. Session-anchored buckets make any divisor line up.
 */
export function pickNative(adapter: Pick<BrokerAdapter, 'supports'>, tf: Timeframe): NativeInterval | null {
    switch (tf.unit) {
        case 'minute':
            for (let count = tf.count; count >= 1; count--) {
                if (tf.count % count === 0 && adapter.supports({ unit: 'minute', count })) {
                    return { unit: 'minute', count };
                }
            }
            return null;
        case 'day':
            return adapter.supports({ unit: 'day' }) ? { unit: 'day' } : null;
        case 'week':
        case 'month': {
            const native: NativeInterval = { unit: tf.unit };
            if (adapter.supports(native)) return native;
            return adapter.supports({ unit: 'day' }) ? { unit: 'day' } : null;
        }
    }
}

/**
 * Answers Vela's `getBars(ticker, timeframe, { from?, to?, limit? })` from any broker:
 * picks the native interval, pages the broker's windows (backward for `limit`, forward for
 * `from`), aligns windows so no bucket is cut in half, and folds into `tf`.
 * Identical concurrent requests share one fetch (chart cells, React StrictMode remounts).
 */
export class HistoryService {
    private readonly inflight = new Map<string, Promise<Bar[]>>();

    getBars(adapter: BrokerAdapter, inst: Instrument, tf: Timeframe, range: HistoryRange): Promise<Bar[]> {
        const key = [adapter.id, inst.ticker, timeframeLabel(tf), range.from, range.to, range.limit].join('|');
        const pending = this.inflight.get(key);
        if (pending) {
            return pending;
        }
        const promise = this.load(adapter, inst, tf, range).finally(() => this.inflight.delete(key));
        this.inflight.set(key, promise);
        return promise;
    }

    private async load(adapter: BrokerAdapter, inst: Instrument, tf: Timeframe, range: HistoryRange): Promise<Bar[]> {
        const native = pickNative(adapter, tf);
        if (!native) {
            throw new UnsupportedTimeframeError(timeframeLabel(tf));
        }
        const now = Date.now();
        const to = Math.min(range.to ?? now, now);
        const earliest = adapter.earliestMs(native);
        const span = adapter.maxSpanMs(native);
        const fold = (raw: Bar[]) => aggregateBars(normalizeBars(raw), tf, inst.exchange);

        if (range.from !== undefined) {
            const from = range.from;
            const raw: Bar[] = [];
            let start = Math.max(alignFetchStart(tf, from, inst.exchange), earliest);
            for (let chunks = 0; start <= to && chunks < MAX_CHUNKS; chunks++) {
                const end = Math.min(to, start + span - 1);
                raw.push(...await adapter.fetchCandles(inst, native, start, end));
                start = end + 1;
            }
            const bars = fold(raw).filter((bar) => bar.time >= from && bar.time <= to);
            return range.limit === undefined ? bars : bars.slice(0, range.limit);
        }

        const limit = Math.min(Math.max(range.limit ?? DEFAULT_BARS_LIMIT, 1), MAX_BARS_PER_REQUEST);
        let raw: Bar[] = [];
        let end = to;
        let empty = 0;
        for (let chunks = 0; chunks < MAX_CHUNKS && end >= earliest; chunks++) {
            const start = Math.max(earliest, alignFetchStart(tf, end - span + DAY_MS, inst.exchange));
            const chunk = await adapter.fetchCandles(inst, native, start, end);
            raw = chunk.concat(raw);
            empty = chunk.length === 0 ? empty + 1 : 0;
            if (empty >= MAX_EMPTY_CHUNKS || start <= earliest || countAtOrBefore(fold(raw), to) >= limit) {
                break;
            }
            end = start - 1;
        }
        const bars = fold(raw);
        const count = countAtOrBefore(bars, to);
        return bars.slice(Math.max(0, count - limit), count);
    }
}

export class UnsupportedTimeframeError extends Error {
    override readonly name = 'UnsupportedTimeframeError';
}
