import { type Bar, DAY_MS, type FeedState, MINUTE_MS, istDateStamp, istMidnight, sessionFor } from '@charting/shared';
import type { BrokerAdapter, NativeInterval, Tick, TickFeed, TickListener } from '../brokers/types.ts';
import type { Instrument } from '../instruments/instrument.ts';

/** A TickFeed tests drive by hand with `push`. */
export class FakeFeed implements TickFeed {
    state: FeedState = 'idle';
    readonly listeners = new Map<string, Set<TickListener>>();

    subscribe(inst: Instrument, listener: TickListener): () => void {
        const set = this.listeners.get(inst.brokerKey) ?? new Set<TickListener>();
        set.add(listener);
        this.listeners.set(inst.brokerKey, set);
        this.state = 'connected';
        return () => {
            set.delete(listener);
            if (set.size === 0) this.listeners.delete(inst.brokerKey);
        };
    }

    push(brokerKey: string, tick: Tick): void {
        for (const listener of this.listeners.get(brokerKey) ?? []) listener(tick);
    }

    close(): void {
        this.listeners.clear();
        this.state = 'idle';
    }
}

export interface FetchCall {
    native: NativeInterval;
    from: number;
    to: number;
}

/**
 * A broker with one index (NIFTY) and one equity (RELIANCE). Every in-session minute (weekdays)
 * has a candle whose close is the minute's index since the window start; volume 1 per minute.
 * Native intervals: 1 and 5 minutes, and days. Minute windows span at most 3 days.
 */
export class FakeBroker implements BrokerAdapter {
    readonly id = 'fake';
    readonly displayName = 'Fake';
    readonly feed = new FakeFeed();
    readonly calls: FetchCall[] = [];
    /** Oldest minute data; earlier windows come back empty. */
    dataStart = Date.UTC(2025, 10, 3);
    candlesEnabled = true;

    async start(): Promise<void> {}

    async loadInstruments(): Promise<Instrument[]> {
        return [
            { ticker: 'NIFTY', exchange: 'NSE', kind: 'index', description: 'Nifty 50', tickSize: 0.05, lotSize: 1, brokerKey: 'IDX|NIFTY' },
            { ticker: 'RELIANCE', exchange: 'NSE', kind: 'equity', description: 'Reliance', tickSize: 0.1, lotSize: 1, brokerKey: 'EQ|RELIANCE' },
        ];
    }

    supports(native: NativeInterval): boolean {
        return native.unit === 'day' || (native.unit === 'minute' && (native.count === 1 || native.count === 5));
    }

    maxSpanMs(native: NativeInterval): number {
        return native.unit === 'minute' ? 3 * DAY_MS : 400 * DAY_MS;
    }

    earliestMs(): number {
        return Date.UTC(2025, 0, 1);
    }

    async fetchCandles(inst: Instrument, native: NativeInterval, from: number, to: number): Promise<Bar[]> {
        this.calls.push({ native, from, to });
        if (!this.candlesEnabled) return [];
        const bars: Bar[] = [];
        const step = native.unit === 'minute' ? native.count * MINUTE_MS : DAY_MS;
        const { open, close } = sessionFor(inst.exchange);
        for (let day = istMidnight(Math.max(from, this.dataStart)); day <= to; day += DAY_MS) {
            const weekday = new Date(istDateStamp(day)).getUTCDay();
            if (weekday === 0 || weekday === 6) continue;
            if (native.unit !== 'minute') {
                const time = istDateStamp(day);
                if (time >= istDateStamp(from)) bars.push({ time, open: 1, high: 2, low: 0, close: 1, volume: 375 });
                continue;
            }
            for (let t = day + open * MINUTE_MS; t < day + close * MINUTE_MS; t += step) {
                if (t >= from && t <= to) {
                    const n = (t - (day + open * MINUTE_MS)) / MINUTE_MS;
                    bars.push({ time: t, open: n, high: n + 1, low: n - 1, close: n + 0.5, volume: native.count });
                }
            }
        }
        return bars;
    }

    async stop(): Promise<void> {
        this.feed.close();
    }
}
