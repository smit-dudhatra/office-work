import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { type Bar, DAY_MS, istDateKey, istDateStamp } from '@charting/shared';
import type { Instrument } from '../../instruments/instrument.ts';
import { cachedDownload } from '../../lib/download.ts';
import { RateLimiter, UpstreamError, describe, requestJson, withRetry } from '../../lib/http.ts';
import type { Logger } from '../../lib/logger.ts';
import { BrokerConfigError, BrokerStartError, type BrokerAdapter, type NativeInterval } from '../types.ts';
import { UpstoxFeed } from './upstox-feed.ts';
import { type UpstoxRow, fromUpstoxRow } from './upstox-instruments.ts';

const API = 'https://api.upstox.com';
const MASTER_URL = 'https://assets.upstox.com/market-quote/instruments/exchange';
const MASTER_FILES = ['NSE', 'BSE', 'MCX'] as const;
/** Cheap authenticated call used to validate the token at startup. */
const PROBE_KEY = 'NSE_INDEX|Nifty 50';

export interface UpstoxConfig {
    accessToken: string | undefined;
    cacheDir: string;
}

type CandleRow = [string, number, number, number, number, number?, number?];

/**
 * Upstox (V3 APIs). Works with a daily access token or the 1-year read-only Analytics Token.
 *
 * History: `/v3/historical-candle/{key}/{unit}/{interval}/{to}/{from}` (dates, inclusive) for
 * past days plus `/v3/historical-candle/intraday/{key}/{unit}/{interval}` for today.
 * Minutes 1–300 are native, as are days, weeks and months.
 * Limits: minutes ≤15 → 1 month per call, >15 → 1 quarter; days → 1 decade; data since
 * Jan 2022 (intraday) / Jan 2000 (daily+). 50 req/s, 500/min, 2000/30 min.
 */
export class UpstoxAdapter implements BrokerAdapter {
    readonly id = 'upstox';
    readonly displayName = 'Upstox';
    readonly feed: UpstoxFeed;
    private readonly config: UpstoxConfig;
    private readonly log: Logger;
    /** ~400 calls/min: under the 500/min cap with room for the feed's authorize calls. */
    private readonly limiter = new RateLimiter(150);

    constructor(config: UpstoxConfig, log: Logger) {
        this.config = config;
        this.log = log;
        this.feed = new UpstoxFeed(() => this.token(), log.child({ part: 'feed' }));
    }

    async start(): Promise<void> {
        this.token();
        const { status } = await this.limiter.run(() =>
            requestJson(`${API}/v3/historical-candle/intraday/${encodeURIComponent(PROBE_KEY)}/days/1`, { headers: this.headers() }),
        ).catch((error: unknown) => {
            throw new BrokerStartError(`Could not reach Upstox: ${describe(error)}`, true, error);
        });
        if (status === 401 || status === 403) {
            throw new BrokerStartError(`Upstox rejected the access token (HTTP ${status}). Daily tokens expire around 03:30 IST; refresh UPSTOX_ACCESS_TOKEN.`, false);
        }
        if (status >= 500) {
            throw new BrokerStartError(`Upstox is unavailable (HTTP ${status})`, true);
        }
    }

    async loadInstruments(): Promise<Instrument[]> {
        const instruments: Instrument[] = [];
        for (const exchange of MASTER_FILES) {
            const file = path.join(this.config.cacheDir, 'upstox', `${exchange}.json.gz`);
            const gz = await cachedDownload(`${MASTER_URL}/${exchange}.json.gz`, file, this.log);
            const rows = JSON.parse(gunzipSync(gz).toString('utf8')) as UpstoxRow[];
            for (const row of rows) {
                const inst = fromUpstoxRow(row);
                if (inst) instruments.push(inst);
            }
        }
        return instruments;
    }

    supports(native: NativeInterval): boolean {
        return native.unit !== 'minute' || (native.count >= 1 && native.count <= 300);
    }

    maxSpanMs(native: NativeInterval): number {
        switch (native.unit) {
            case 'minute':
                return (native.count <= 15 ? 28 : 88) * DAY_MS;
            case 'day':
                // A decade is allowed; stay well under it because week/month windows align down.
                return 3_000 * DAY_MS;
            default:
                return 25 * 365 * DAY_MS;
        }
    }

    earliestMs(native: NativeInterval): number {
        return native.unit === 'minute' ? Date.UTC(2022, 0, 1) : Date.UTC(2000, 0, 1);
    }

    async fetchCandles(inst: Instrument, native: NativeInterval, from: number, to: number): Promise<Bar[]> {
        const [unit, interval] = native.unit === 'minute' ? ['minutes', native.count]
            : native.unit === 'day' ? ['days', 1] : native.unit === 'week' ? ['weeks', 1] : ['months', 1];
        const key = encodeURIComponent(inst.brokerKey);
        const fromKey = istDateKey(from);
        const toKey = istDateKey(to);
        const today = istDateKey(Date.now());
        const rows: CandleRow[] = [];
        if (fromKey < today) {
            rows.push(...await this.candles(`${API}/v3/historical-candle/${key}/${unit}/${interval}/${toKey < today ? toKey : previousDay(today)}/${fromKey}`));
        }
        if (toKey >= today && (unit === 'minutes' || unit === 'days')) {
            rows.push(...await this.candles(`${API}/v3/historical-candle/intraday/${key}/${unit}/${interval}`));
        }
        const dated = native.unit !== 'minute';
        const bars: Bar[] = [];
        for (const [stamp, open, high, low, close, volume] of rows) {
            const parsed = Date.parse(stamp);
            const time = dated ? istDateStamp(parsed) : parsed;
            if (Number.isFinite(time) && time >= (dated ? istDateStamp(from) : from) && time <= to) {
                bars.push(volume === undefined ? { time, open, high, low, close } : { time, open, high, low, close, volume });
            }
        }
        return bars.sort((a, b) => a.time - b.time);
    }

    async stop(): Promise<void> {
        this.feed.close();
    }

    private async candles(url: string): Promise<CandleRow[]> {
        const { status, body } = await withRetry(() => this.limiter.run(() => requestJson(url, { headers: this.headers() })));
        if (status === 200) {
            return (body as { data?: { candles?: CandleRow[] } } | null)?.data?.candles ?? [];
        }
        const error = (body as { errors?: Array<{ errorCode?: string; message?: string }> } | null)?.errors?.[0];
        throw new UpstreamError(`Upstox candles: ${error?.message ?? `HTTP ${status}`}`, {
            status,
            retryable: status === 429 || status >= 500,
            ...(error?.errorCode ? { code: error.errorCode } : {}),
        });
    }

    private headers(): Record<string, string> {
        return { Authorization: `Bearer ${this.token()}` };
    }

    private token(): string {
        const token = this.config.accessToken;
        if (!token) {
            throw new BrokerConfigError('Set UPSTOX_ACCESS_TOKEN (a daily token, or the 1-year Analytics Token).');
        }
        return token;
    }
}

function previousDay(dateKey: string): string {
    return new Date(Date.parse(`${dateKey}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}
