import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MINUTE_MS, istTime, parseTimeframe } from '@charting/shared';
import { HistoryService, pickNative } from './history.ts';
import { FakeBroker } from './testing/fake-broker.ts';

const nifty = async (broker: FakeBroker) => (await broker.loadInstruments())[0]!;
/** Wednesday 17 Dec 2025, 15:29 IST: the last minute of the session. */
const TO = istTime('2025-12-17', 15 * 60 + 29);

describe('pickNative', () => {
    const broker = new FakeBroker();
    it('uses the timeframe itself, else its largest served divisor', () => {
        assert.deepEqual(pickNative(broker, parseTimeframe('5')!), { unit: 'minute', count: 5 });
        assert.deepEqual(pickNative(broker, parseTimeframe('15')!), { unit: 'minute', count: 5 });
        assert.deepEqual(pickNative(broker, parseTimeframe('7')!), { unit: 'minute', count: 1 });
        assert.deepEqual(pickNative(broker, parseTimeframe('W')!), { unit: 'day' });
        assert.deepEqual(pickNative(broker, parseTimeframe('3M')!), { unit: 'day' });
    });
});

describe('HistoryService.getBars', () => {
    it('pages back in windows no wider than the broker allows until `limit` bars are found', async () => {
        const broker = new FakeBroker();
        const bars = await new HistoryService().getBars(broker, await nifty(broker), parseTimeframe('15')!, { to: TO, limit: 100 });
        // 25 bars of 15 minutes per session → 4 sessions; Mon 15 to Wed 17 is only 3.
        assert.equal(bars.length, 100);
        assert.ok(broker.calls.length >= 2, 'needed more than one window');
        for (const call of broker.calls) {
            assert.ok(call.to - call.from < broker.maxSpanMs(call.native), 'window within the broker limit');
            assert.deepEqual(call.native, { unit: 'minute', count: 5 });
        }
        const last = bars.at(-1)!;
        assert.equal(last.time, istTime('2025-12-17', 15 * 60 + 15));
        // Folded from three 5-minute candles: open of the first, close of the last, summed volume.
        assert.deepEqual(last, { time: last.time, open: 360, high: 371, low: 359, close: 370.5, volume: 15 });
        assert.ok(bars.every((bar, i) => i === 0 || bar.time > bars[i - 1]!.time), 'ascending');
    });

    it('stops at the start of the data instead of paging forever', async () => {
        const broker = new FakeBroker();
        broker.dataStart = istTime('2025-12-16');
        const bars = await new HistoryService().getBars(broker, await nifty(broker), parseTimeframe('60')!, { to: TO, limit: 500 });
        assert.equal(bars.length, 14); // 7 hourly bars × 2 sessions
        assert.ok(broker.calls.length <= 4);
    });

    it('answers a `from` window forward and inclusive', async () => {
        const broker = new FakeBroker();
        const from = istTime('2025-12-17', 15 * 60);
        const bars = await new HistoryService().getBars(broker, await nifty(broker), parseTimeframe('5')!, { from, to: TO });
        assert.deepEqual(bars.map((b) => (b.time - from) / MINUTE_MS), [0, 5, 10, 15, 20, 25]);
    });

    it('builds weeks from days, stamped on Monday 00:00 UTC', async () => {
        const broker = new FakeBroker();
        const bars = await new HistoryService().getBars(broker, await nifty(broker), parseTimeframe('W')!, { to: TO, limit: 2 });
        assert.deepEqual(bars.map((b) => [new Date(b.time).toISOString().slice(0, 10), b.volume]), [
            ['2025-12-08', 5 * 375],
            ['2025-12-15', 3 * 375],
        ]);
    });

    it('shares one fetch between identical concurrent requests', async () => {
        const broker = new FakeBroker();
        const history = new HistoryService();
        const inst = await nifty(broker);
        const [a, b] = await Promise.all([
            history.getBars(broker, inst, parseTimeframe('5')!, { to: TO, limit: 10 }),
            history.getBars(broker, inst, parseTimeframe('5')!, { to: TO, limit: 10 }),
        ]);
        assert.equal(a, b);
        assert.equal(broker.calls.length, 1);
    });
});
