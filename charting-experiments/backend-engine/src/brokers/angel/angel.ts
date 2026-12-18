import path from 'node:path';
import { type Bar, DAY_MS, istDateStamp, istDateTime } from '@charting/shared';
import type { Instrument } from '../../instruments/instrument.ts';
import { cachedDownload } from '../../lib/download.ts';
import type { Logger } from '../../lib/logger.ts';
import type { BrokerAdapter, NativeInterval } from '../types.ts';
import { AngelFeed } from './angel-feed.ts';
import { type AngelRow, fromAngelRow } from './angel-instruments.ts';
import { type AngelCredentials, AngelSession } from './angel-session.ts';

const MASTER_URL = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const CANDLE_PATH = '/rest/secure/angelbroking/historical/v1/getCandleData';

/** Native intervals and the most days one getCandleData call may span (Angel's documented limits, minus a day). */
const MINUTE_INTERVALS = new Map<number, { name: string; maxDays: number }>([
    [1, { name: 'ONE_MINUTE', maxDays: 29 }],
    [3, { name: 'THREE_MINUTE', maxDays: 59 }],
    [5, { name: 'FIVE_MINUTE', maxDays: 99 }],
    [10, { name: 'TEN_MINUTE', maxDays: 99 }],
    [15, { name: 'FIFTEEN_MINUTE', maxDays: 199 }],
    [30, { name: 'THIRTY_MINUTE', maxDays: 199 }],
    [60, { name: 'ONE_HOUR', maxDays: 399 }],
]);
/** ONE_DAY allows 2000 days; stay under it because week/month windows align down. */
const DAY_MAX_DAYS = 1_500;

type CandleRow = [string, number, number, number, number, number?];

export interface AngelConfig extends AngelCredentials {
    cacheDir: string;
}

/**
 * Angel One SmartAPI. Needs API key, client code, PIN and the TOTP secret (for unattended login).
 * Native candles: 1/3/5/10/15/30/60 minutes and 1 day; HistoryService aggregates the rest
 * (45m from 15m, 2h from 60m, weeks and months from days).
 */
export class AngelAdapter implements BrokerAdapter {
    readonly id = 'angel';
    readonly displayName = 'Angel One';
    readonly feed: AngelFeed;
    private readonly session: AngelSession;
    private readonly cacheDir: string;
    private readonly log: Logger;

    constructor(config: AngelConfig, log: Logger) {
        this.cacheDir = config.cacheDir;
        this.log = log;
        this.session = new AngelSession(config, log);
        this.feed = new AngelFeed(this.session, log.child({ part: 'feed' }));
    }

    async start(): Promise<void> {
        this.session.requireCredentials();
        await this.session.login();
    }

    async loadInstruments(): Promise<Instrument[]> {
        const file = path.join(this.cacheDir, 'angel', 'OpenAPIScripMaster.json');
        const rows = JSON.parse((await cachedDownload(MASTER_URL, file, this.log)).toString('utf8')) as AngelRow[];
        const instruments: Instrument[] = [];
        for (const row of rows) {
            const inst = fromAngelRow(row);
            if (inst) instruments.push(inst);
        }
        return instruments;
    }

    supports(native: NativeInterval): boolean {
        return native.unit === 'day' || (native.unit === 'minute' && MINUTE_INTERVALS.has(native.count));
    }

    maxSpanMs(native: NativeInterval): number {
        const days = native.unit === 'minute' ? MINUTE_INTERVALS.get(native.count)?.maxDays ?? 29 : DAY_MAX_DAYS;
        return days * DAY_MS;
    }

    earliestMs(native: NativeInterval): number {
        return native.unit === 'minute' ? Date.UTC(2016, 0, 1) : Date.UTC(2000, 0, 1);
    }

    async fetchCandles(inst: Instrument, native: NativeInterval, from: number, to: number): Promise<Bar[]> {
        const interval = native.unit === 'minute' ? MINUTE_INTERVALS.get(native.count)?.name : native.unit === 'day' ? 'ONE_DAY' : undefined;
        if (!interval) {
            throw new Error(`Angel One does not serve ${native.unit} candles natively`);
        }
        const [exchange = '', symboltoken = ''] = inst.brokerKey.split('|');
        const rows = await this.session.post<CandleRow[]>(CANDLE_PATH, {
            exchange,
            symboltoken,
            interval,
            fromdate: istDateTime(from),
            todate: istDateTime(to),
        });
        const dated = native.unit === 'day';
        const bars: Bar[] = [];
        for (const [stamp, open, high, low, close, volume] of rows ?? []) {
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
}
