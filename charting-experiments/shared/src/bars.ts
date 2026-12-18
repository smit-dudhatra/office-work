import type { Exchange } from './market.ts';
import { bucketStart, type Timeframe } from './timeframes.ts';

/**
 * One candle, in Vela's neutral shape: `time` is the bar OPEN time in epoch ms;
 * daily and coarser bars are dates stamped 00:00 UTC.
 */
export interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
}

/** Sort ascending by time and drop duplicates, keeping the LAST bar seen for a time. */
export function normalizeBars(bars: readonly Bar[]): Bar[] {
    const byTime = new Map<number, Bar>();
    for (const bar of bars) {
        if (Number.isFinite(bar.time)) {
            byTime.set(bar.time, bar);
        }
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Fold finer bars into `tf` buckets. Input must be ascending. Bars outside the session
 * (intraday) are dropped. Volume is summed when any input bar carries it.
 */
export function aggregateBars(bars: readonly Bar[], tf: Timeframe, exchange: Exchange): Bar[] {
    const out: Bar[] = [];
    let current: Bar | null = null;
    for (const bar of bars) {
        const time = bucketStart(tf, bar.time, exchange);
        if (time === null) {
            continue;
        }
        if (current && current.time === time) {
            current.high = Math.max(current.high, bar.high);
            current.low = Math.min(current.low, bar.low);
            current.close = bar.close;
            if (bar.volume !== undefined) {
                current.volume = (current.volume ?? 0) + bar.volume;
            }
            continue;
        }
        current = { time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
        if (bar.volume !== undefined) {
            current.volume = bar.volume;
        }
        out.push(current);
    }
    return out;
}

/** Number of bars with `time <= t` (bars ascending). */
export function countAtOrBefore(bars: readonly Bar[], t: number): number {
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((bars[mid]?.time ?? Infinity) <= t) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}
