import { type Bar, type Timeframe, bucketStart, timeframeLabel } from '@charting/shared';
import type { BrokerAdapter, Tick } from './brokers/types.ts';
import type { HistoryService } from './history.ts';
import type { Instrument } from './instruments/instrument.ts';
import { describe } from './lib/http.ts';
import type { Logger } from './lib/logger.ts';

export type BarListener = (bar: Bar) => void;

interface Series {
    key: string;
    adapter: BrokerAdapter;
    inst: Instrument;
    tf: Timeframe;
    /** The current (forming) candle; null until the first tick or a usable seed. */
    forming: Bar | null;
    lastDayVolume: number | undefined;
    listeners: Set<BarListener>;
    release: () => void;
    dirty: boolean;
}

/** Coalesce tick bursts: each series pushes at most 4 updates a second. */
const FLUSH_MS = 250;

/**
 * Builds live candles from broker ticks, once per (broker, ticker, timeframe) however many
 * browser tabs or chart cells watch it.
 *
 * - Seeded from history, so the forming candle's open/high/low include ticks from before the
 *   subscription.
 * - Buckets follow the same session-anchored rules as history (shared `bucketStart`), and
 *   ticks outside the session are ignored, so live bars line up with fetched ones.
 * - Volume is the difference of the broker's cumulative day volume between ticks
 *   (the daily bar takes it directly). Indices have none.
 * - A bar "closes" when the first tick of the next bucket arrives: the closed bar is sent once
 *   more with its final values, then the new one (Vela's rule: a newer `time` closes the bar).
 */
export class LiveHub {
    private readonly series = new Map<string, Series>();
    private readonly history: HistoryService;
    private readonly log: Logger;
    private timer: NodeJS.Timeout | null = null;

    constructor(history: HistoryService, log: Logger) {
        this.history = history;
        this.log = log;
    }

    subscribe(adapter: BrokerAdapter, inst: Instrument, tf: Timeframe, listener: BarListener): () => void {
        const key = `${adapter.id}|${inst.ticker}|${timeframeLabel(tf)}`;
        let series = this.series.get(key);
        if (!series) {
            const created: Series = {
                key, adapter, inst, tf,
                forming: null,
                lastDayVolume: undefined,
                listeners: new Set(),
                release: () => {},
                dirty: false,
            };
            this.series.set(key, created);
            created.release = adapter.feed.subscribe(inst, (tick) => this.onTick(created, tick));
            void this.seed(created);
            series = created;
        }
        series.listeners.add(listener);
        if (series.forming) {
            listener({ ...series.forming });
        }
        this.timer ??= setInterval(() => this.flush(), FLUSH_MS);

        const owned = series;
        return () => {
            owned.listeners.delete(listener);
            if (owned.listeners.size === 0 && this.series.get(key) === owned) {
                owned.release();
                this.series.delete(key);
                if (this.series.size === 0 && this.timer) {
                    clearInterval(this.timer);
                    this.timer = null;
                }
            }
        };
    }

    close(): void {
        for (const series of this.series.values()) {
            series.release();
        }
        this.series.clear();
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    private onTick(series: Series, tick: Tick): void {
        const time = bucketStart(series.tf, tick.time, series.inst.exchange);
        if (time === null) {
            return;
        }
        let volumeDelta: number | undefined;
        if (tick.dayVolume !== undefined) {
            const previous = series.lastDayVolume;
            series.lastDayVolume = tick.dayVolume;
            volumeDelta = previous === undefined ? 0 : tick.dayVolume >= previous ? tick.dayVolume - previous : tick.dayVolume;
        }
        const daily = series.tf.unit === 'day';
        const forming = series.forming;
        if (forming && time < forming.time) {
            return;
        }
        if (!forming || time > forming.time) {
            if (forming) {
                this.emit(series, forming);
            }
            const bar: Bar = { time, open: tick.price, high: tick.price, low: tick.price, close: tick.price };
            if (volumeDelta !== undefined) {
                bar.volume = daily ? tick.dayVolume : volumeDelta;
            }
            series.forming = bar;
        } else {
            forming.high = Math.max(forming.high, tick.price);
            forming.low = Math.min(forming.low, tick.price);
            forming.close = tick.price;
            if (volumeDelta !== undefined) {
                forming.volume = daily ? tick.dayVolume : (forming.volume ?? 0) + volumeDelta;
            }
        }
        series.dirty = true;
    }

    private async seed(series: Series): Promise<void> {
        try {
            const bars = await this.history.getBars(series.adapter, series.inst, series.tf, { limit: 2 });
            const last = bars.at(-1);
            const current = bucketStart(series.tf, Date.now(), series.inst.exchange);
            if (!last || current === null || last.time !== current || this.series.get(series.key) !== series) {
                return;
            }
            const forming = series.forming;
            if (!forming || forming.time < last.time) {
                series.forming = { ...last };
            } else if (forming.time === last.time) {
                forming.open = last.open;
                forming.high = Math.max(forming.high, last.high);
                forming.low = Math.min(forming.low, last.low);
                if (last.volume !== undefined) {
                    forming.volume = Math.max(forming.volume ?? 0, last.volume);
                }
            }
            series.dirty = true;
        } catch (error) {
            this.log.warn({ series: series.key, err: describe(error) }, 'could not seed the live candle from history');
        }
    }

    private flush(): void {
        for (const series of this.series.values()) {
            if (series.dirty && series.forming) {
                series.dirty = false;
                this.emit(series, series.forming);
            }
        }
    }

    private emit(series: Series, bar: Bar): void {
        for (const listener of series.listeners) {
            try {
                listener({ ...bar });
            } catch (error) {
                this.log.error({ series: series.key, err: describe(error) }, 'live bar listener failed');
            }
        }
    }
}
