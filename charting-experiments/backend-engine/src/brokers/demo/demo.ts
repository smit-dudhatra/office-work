import {
    type Bar,
    DAY_MS,
    type FeedState,
    MINUTE_MS,
    inSession,
    istDateKey,
    istDateStamp,
    istMidnight,
    sessionFor,
} from '@charting/shared';
import { type Instrument, derivativeDescription, futureTicker } from '../../instruments/instrument.ts';
import type { BrokerAdapter, NativeInterval, TickFeed, TickListener } from '../types.ts';

/**
 * A credential-free broker for development and tests (`BROKERS=demo`). Prices are a
 * deterministic function of time, so history and live ticks always agree and every request
 * is repeatable. Weekdays only, no holidays. MCX contracts trade until 23:55 IST, so the live
 * path can be exercised in the evening.
 *
 * Native candles: 1 minute and 1 day, so the aggregation paths (5m, 1h, W, M) are exercised too.
 */
interface DemoSpec {
    base: number;
    volPerMinute: number;
    seed: number;
}

const YEAR_MS = 365 * DAY_MS;
const REFERENCE = Date.UTC(2025, 0, 1);

export class DemoAdapter implements BrokerAdapter {
    readonly id = 'demo';
    readonly displayName = 'Demo (synthetic)';
    readonly feed: DemoFeed;
    private readonly specs = new Map<string, DemoSpec>();
    private readonly dailyCache = new Map<string, Bar>();

    constructor() {
        this.feed = new DemoFeed((inst, t) => this.price(inst, t), (inst, t) => this.dayVolume(inst, t));
    }

    async start(): Promise<void> {}

    async loadInstruments(): Promise<Instrument[]> {
        const expiry = istDateKey(Date.now() + 20 * DAY_MS);
        const list: Array<Instrument & { spec: DemoSpec }> = [
            { ticker: 'NIFTY', exchange: 'NSE', kind: 'index', description: 'Nifty 50 (demo)', tickSize: 0.05, lotSize: 1, brokerKey: 'NIFTY', spec: { base: 25_800, volPerMinute: 0, seed: 1 } },
            { ticker: 'BANKNIFTY', exchange: 'NSE', kind: 'index', description: 'Nifty Bank (demo)', tickSize: 0.05, lotSize: 1, brokerKey: 'BANKNIFTY', spec: { base: 57_500, volPerMinute: 0, seed: 2 } },
            { ticker: 'RELIANCE', exchange: 'NSE', kind: 'equity', description: 'Reliance Industries (demo)', tickSize: 0.1, lotSize: 1, brokerKey: 'RELIANCE', spec: { base: 1_480, volPerMinute: 30_000, seed: 3 } },
            ...(['CRUDEOIL', 'GOLD'] as const).map((underlying, i) => ({
                ticker: futureTicker(underlying, expiry),
                exchange: 'MCX' as const,
                kind: 'future' as const,
                description: `${derivativeDescription(underlying, expiry)} (demo)`,
                tickSize: 1,
                lotSize: underlying === 'GOLD' ? 1 : 100,
                underlying,
                expiry,
                brokerKey: underlying,
                spec: { base: underlying === 'GOLD' ? 121_000 : 5_600, volPerMinute: 1_500, seed: 4 + i },
            })),
        ];
        for (const { spec, brokerKey } of list) {
            this.specs.set(brokerKey, spec);
        }
        return list.map(({ spec: _spec, ...inst }) => inst);
    }

    supports(native: NativeInterval): boolean {
        return native.unit === 'day' || (native.unit === 'minute' && native.count === 1);
    }

    maxSpanMs(native: NativeInterval): number {
        return (native.unit === 'minute' ? 20 : 1_500) * DAY_MS;
    }

    earliestMs(): number {
        return Date.UTC(2018, 0, 1);
    }

    async fetchCandles(inst: Instrument, native: NativeInterval, from: number, to: number): Promise<Bar[]> {
        const now = Date.now();
        const end = Math.min(to, now);
        const bars: Bar[] = [];
        const { open, close } = sessionFor(inst.exchange);
        for (let day = istMidnight(from); day <= end; day += DAY_MS) {
            const weekday = new Date(istDateStamp(day)).getUTCDay();
            if (weekday === 0 || weekday === 6) continue;
            const sessionOpen = day + open * MINUTE_MS;
            const sessionClose = Math.min(day + close * MINUTE_MS, now);
            if (native.unit === 'day') {
                const daily = sessionOpen <= end ? this.dailyCandle(inst, day, sessionOpen, sessionClose, now) : null;
                if (daily) bars.push(daily);
                continue;
            }
            for (let t = sessionOpen; t < sessionClose && t <= end; t += MINUTE_MS) {
                if (t >= from) bars.push(this.minuteCandle(inst, t, now));
            }
        }
        return bars;
    }

    async stop(): Promise<void> {
        this.feed.close();
    }

    private minuteCandle(inst: Instrument, start: number, now: number): Bar {
        return this.candle(inst, start, Math.min(start + MINUTE_MS, now), 10_000, start);
    }

    /** The day folded from its own minute candles, so every timeframe agrees. Completed days are cached. */
    private dailyCandle(inst: Instrument, day: number, sessionOpen: number, sessionClose: number, now: number): Bar | null {
        const key = `${inst.brokerKey}|${day}`;
        const cached = this.dailyCache.get(key);
        if (cached) return cached;
        let bar: Bar | null = null;
        for (let t = sessionOpen; t < sessionClose; t += MINUTE_MS) {
            const minute = this.minuteCandle(inst, t, now);
            if (!bar) {
                bar = { ...minute, time: istDateStamp(day) };
                continue;
            }
            bar.high = Math.max(bar.high, minute.high);
            bar.low = Math.min(bar.low, minute.low);
            bar.close = minute.close;
            if (minute.volume !== undefined) bar.volume = (bar.volume ?? 0) + minute.volume;
        }
        if (bar && sessionClose < now) this.dailyCache.set(key, bar);
        return bar;
    }

    private candle(inst: Instrument, start: number, end: number, step: number, time: number): Bar {
        let high = -Infinity;
        let low = Infinity;
        for (let t = start; t < end; t += step) {
            const p = this.price(inst, t);
            high = Math.max(high, p);
            low = Math.min(low, p);
        }
        const open = this.price(inst, start);
        const close = this.price(inst, Math.max(start, end - 1));
        const bar: Bar = { time, open, high: Math.max(high, open, close), low: Math.min(low, open, close), close };
        const spec = this.spec(inst);
        if (spec.volPerMinute > 0) {
            bar.volume = Math.round(spec.volPerMinute * ((end - start) / MINUTE_MS) * (0.5 + noise(spec.seed + 7, Math.floor(start / MINUTE_MS)) ** 2));
        }
        return bar;
    }

    private price(inst: Instrument, t: number): number {
        const spec = this.spec(inst);
        const days = t / DAY_MS;
        const s = spec.seed;
        const trend = 0.1 * ((t - REFERENCE) / YEAR_MS);
        const slow = 0.05 * Math.sin((2 * Math.PI * days) / 47 + s) + 0.02 * Math.sin((2 * Math.PI * days) / 9 + 2 * s);
        const intraday = 0.006 * Math.sin((2 * Math.PI * t) / (5.3 * 3_600_000) + 3 * s) + 0.003 * Math.sin((2 * Math.PI * t) / (41 * MINUTE_MS) + s);
        const jitter = 0.0012 * noise(s, Math.floor(t / MINUTE_MS)) + 0.0003 * noise(s + 1, Math.floor(t / 5_000));
        const raw = spec.base * Math.exp(trend + slow + intraday + jitter);
        return Number((Math.round(raw / inst.tickSize) * inst.tickSize).toFixed(2));
    }

    private dayVolume(inst: Instrument, t: number): number | undefined {
        const spec = this.spec(inst);
        if (spec.volPerMinute === 0) return undefined;
        const minutes = Math.max(0, (t - istMidnight(t)) / MINUTE_MS - sessionFor(inst.exchange).open);
        return Math.round(spec.volPerMinute * minutes);
    }

    private spec(inst: Instrument): DemoSpec {
        return this.specs.get(inst.brokerKey) ?? { base: 100, volPerMinute: 0, seed: 0 };
    }
}

/** Ticks every 500 ms for subscribed instruments, during their session. */
class DemoFeed implements TickFeed {
    state: FeedState = 'idle';
    private readonly listeners = new Map<string, { inst: Instrument; set: Set<TickListener> }>();
    private timer: NodeJS.Timeout | null = null;
    private readonly price: (inst: Instrument, t: number) => number;
    private readonly volume: (inst: Instrument, t: number) => number | undefined;

    constructor(price: (inst: Instrument, t: number) => number, volume: (inst: Instrument, t: number) => number | undefined) {
        this.price = price;
        this.volume = volume;
    }

    subscribe(inst: Instrument, listener: TickListener): () => void {
        const entry = this.listeners.get(inst.brokerKey) ?? { inst, set: new Set<TickListener>() };
        entry.set.add(listener);
        this.listeners.set(inst.brokerKey, entry);
        if (!this.timer) {
            this.timer = setInterval(() => this.tick(), 500);
            this.state = 'connected';
        }
        return () => {
            entry.set.delete(listener);
            if (entry.set.size === 0) this.listeners.delete(inst.brokerKey);
            if (this.listeners.size === 0) this.close();
        };
    }

    close(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.state = 'idle';
    }

    private tick(): void {
        const now = Date.now();
        for (const { inst, set } of this.listeners.values()) {
            if (!inSession(inst.exchange, now)) continue;
            const dayVolume = this.volume(inst, now);
            const tick = dayVolume === undefined ? { time: now, price: this.price(inst, now) } : { time: now, price: this.price(inst, now), dayVolume };
            for (const listener of set) listener(tick);
        }
    }
}

/** Deterministic noise in [-1, 1] for an integer step. */
function noise(seed: number, step: number): number {
    let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(step, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h ^= h >>> 16;
    return ((h >>> 0) / 0xffffffff) * 2 - 1;
}
