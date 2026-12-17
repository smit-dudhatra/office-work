import { DAY_MS, MINUTE_MS, type Exchange, istDateStamp, istMidnight, sessionFor } from './market.ts';

/**
 * A chart timeframe, normalized from Vela's spellings.
 *
 * - Intraday buckets are anchored to the session open (09:15 IST on NSE/BSE, 09:00 on MCX),
 *   the way Indian brokers build candles: 60-minute bars open at 09:15, 10:15, ….
 * - Daily and coarser bars are DATES, stamped 00:00 UTC (Vela's rule for date bars).
 * - Multi-day bars (`2D`) and seconds are not served: their bucket edges are not stable.
 */
export type Timeframe =
    | { unit: 'minute'; count: number }
    | { unit: 'day'; count: 1 }
    | { unit: 'week'; count: number }
    | { unit: 'month'; count: number };

const MINUTES_PER_DAY = 1_440;
const MINUTES_PER_WEEK = 10_080;
const MINUTES_PER_MONTH = 43_200;
const WEEK_MS = 7 * DAY_MS;
/** 5 Jan 1970 was a Monday: week buckets are counted from it. */
const EPOCH_MONDAY = Date.UTC(1970, 0, 5);

/** Timeframes listed to Vela as served (`ProviderInfo.supportedTimeframes`, uppercase canonical form). */
export const SUPPORTED_TIMEFRAMES: readonly string[] = [
    '1', '2', '3', '5', '10', '15', '30', '45', '60', '75', '120', '180', '240', 'D', 'W', 'M', '3M', '6M', '12M',
];

/**
 * Parse Vela's timeframe strings: bare minutes (`'5'`, `'60'`, `'1440'`), `S/H/D/W/M/Y` suffixes and
 * lowercase aliases (`'15m'`, `'1h'`, `'1d'`, `'1w'`). Uppercase `M` is a MONTH, lowercase `m` a minute.
 * Returns null for anything not served (seconds, multi-day, zero, garbage).
 */
export function parseTimeframe(raw: string): Timeframe | null {
    const match = /^(\d*)\s*([a-zA-Z]?)$/.exec(raw.trim());
    if (!match || (match[1] === '' && match[2] === '')) {
        return null;
    }
    const n = match[1] === '' ? 1 : Number.parseInt(match[1] ?? '', 10);
    if (!Number.isSafeInteger(n) || n < 1) {
        return null;
    }
    switch (match[2]) {
        case '':
        case 'm':
            if (n % MINUTES_PER_MONTH === 0) return { unit: 'month', count: n / MINUTES_PER_MONTH };
            if (n % MINUTES_PER_WEEK === 0) return { unit: 'week', count: n / MINUTES_PER_WEEK };
            if (n === MINUTES_PER_DAY) return { unit: 'day', count: 1 };
            return n < MINUTES_PER_DAY ? { unit: 'minute', count: n } : null;
        case 'h':
        case 'H':
            return n * 60 < MINUTES_PER_DAY ? { unit: 'minute', count: n * 60 } : null;
        case 'd':
        case 'D':
            return n === 1 ? { unit: 'day', count: 1 } : null;
        case 'w':
        case 'W':
            return { unit: 'week', count: n };
        case 'M':
            return { unit: 'month', count: n };
        case 'y':
        case 'Y':
            return { unit: 'month', count: 12 * n };
        default:
            return null;
    }
}

/** The canonical Vela spelling: `'5'`, `'D'`, `'W'`, `'2W'`, `'M'`, `'3M'`. */
export function timeframeLabel(tf: Timeframe): string {
    switch (tf.unit) {
        case 'minute':
            return String(tf.count);
        case 'day':
            return 'D';
        case 'week':
            return tf.count === 1 ? 'W' : `${tf.count}W`;
        case 'month':
            return tf.count === 1 ? 'M' : `${tf.count}M`;
    }
}

export function isIntraday(tf: Timeframe): tf is { unit: 'minute'; count: number } {
    return tf.unit === 'minute';
}

/** Rough bar length, for sizing fetch windows. Months count as 31 days. */
export function approxBarMs(tf: Timeframe): number {
    switch (tf.unit) {
        case 'minute':
            return tf.count * MINUTE_MS;
        case 'day':
            return DAY_MS;
        case 'week':
            return tf.count * WEEK_MS;
        case 'month':
            return tf.count * 31 * DAY_MS;
    }
}

/**
 * Open time of the bucket containing `t`, or null when `t` is outside the exchange session
 * (intraday only; date buckets take any time of the IST day).
 *
 * `t` may be a tick time, an intraday bar's open time, or a date stamp (00:00 UTC), which
 * falls at 05:30 IST on the same date, so all three land on the right IST day.
 */
export function bucketStart(tf: Timeframe, t: number, exchange: Exchange): number | null {
    switch (tf.unit) {
        case 'minute': {
            const { open, close } = sessionFor(exchange);
            const midnight = istMidnight(t);
            const sessionOpen = midnight + open * MINUTE_MS;
            if (t < sessionOpen || t >= midnight + close * MINUTE_MS) {
                return null;
            }
            const size = tf.count * MINUTE_MS;
            return sessionOpen + Math.floor((t - sessionOpen) / size) * size;
        }
        case 'day':
            return istDateStamp(t);
        case 'week': {
            const day = istDateStamp(t);
            const size = tf.count * WEEK_MS;
            return EPOCH_MONDAY + Math.floor((day - EPOCH_MONDAY) / size) * size;
        }
        case 'month': {
            const date = new Date(istDateStamp(t));
            const index = date.getUTCFullYear() * 12 + date.getUTCMonth();
            const start = Math.floor(index / tf.count) * tf.count;
            return Date.UTC(Math.floor(start / 12), start % 12, 1);
        }
    }
}

/**
 * The earliest time a fetch window should start at so its first bucket is complete:
 * the IST midnight for intraday, the bucket start for date buckets.
 */
export function alignFetchStart(tf: Timeframe, t: number, exchange: Exchange): number {
    if (tf.unit === 'minute' || tf.unit === 'day') {
        return istMidnight(t);
    }
    const bucket = bucketStart(tf, t, exchange) ?? istDateStamp(t);
    return istMidnight(bucket);
}
