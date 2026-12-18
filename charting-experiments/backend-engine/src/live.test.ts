import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Bar, istTime, parseTimeframe } from '@charting/shared';
import { HistoryService } from './history.ts';
import { sleep } from './lib/http.ts';
import { LiveHub } from './live.ts';
import { FakeBroker } from './testing/fake-broker.ts';

const silentLog = { warn() {}, error() {}, info() {}, debug() {}, child() { return silentLog; } } as never;
const at = (h: number, m: number, s = 0) => istTime('2025-12-17', h * 60 + m) + s * 1000;

async function setup() {
    const broker = new FakeBroker();
    broker.candlesEnabled = false; // no history seed: the bars come from the ticks below only
    const [, reliance] = await broker.loadInstruments();
    const hub = new LiveHub(new HistoryService(), silentLog);
    const received: Bar[] = [];
    const release = hub.subscribe(broker, reliance!, parseTimeframe('5')!, (bar) => received.push(bar));
    return { broker, hub, received, release };
}

describe('LiveHub', () => {
    it('builds a candle from ticks and closes it when the next bucket starts', async () => {
        const { broker, hub, received, release } = await setup();
        broker.feed.push('EQ|RELIANCE', { time: at(10, 0, 5), price: 100, dayVolume: 1_000 });
        broker.feed.push('EQ|RELIANCE', { time: at(10, 1), price: 103, dayVolume: 1_010 });
        broker.feed.push('EQ|RELIANCE', { time: at(10, 3), price: 99, dayVolume: 1_015 });
        broker.feed.push('EQ|RELIANCE', { time: at(10, 4), price: 101, dayVolume: 1_030 });
        // The first tick of 10:05 closes the 10:00 bar: it is sent at once with its final values.
        broker.feed.push('EQ|RELIANCE', { time: at(10, 5, 1), price: 102, dayVolume: 1_031 });
        assert.deepEqual(received.at(-1), { time: at(10, 0), open: 100, high: 103, low: 99, close: 101, volume: 30 });

        await sleep(300); // the coalescing flush pushes the forming 10:05 bar
        assert.deepEqual(received.at(-1), { time: at(10, 5), open: 102, high: 102, low: 102, close: 102, volume: 1 });
        release();
        hub.close();
    });

    it('ignores late ticks and ticks outside the session', async () => {
        const { broker, hub, received, release } = await setup();
        broker.feed.push('EQ|RELIANCE', { time: at(9, 10), price: 50 }); // pre-open
        broker.feed.push('EQ|RELIANCE', { time: at(11, 0), price: 100 });
        broker.feed.push('EQ|RELIANCE', { time: at(10, 59), price: 1 }); // older bucket
        broker.feed.push('EQ|RELIANCE', { time: at(15, 31), price: 500 }); // after the close
        await sleep(300);
        assert.deepEqual(received, [{ time: at(11, 0), open: 100, high: 100, low: 100, close: 100 }]);
        release();
        hub.close();
    });

    it('shares one feed subscription per series and releases it with the last listener', async () => {
        const { broker, hub, release } = await setup();
        const [, reliance] = await broker.loadInstruments();
        const second = hub.subscribe(broker, reliance!, parseTimeframe('5')!, () => {});
        assert.equal(broker.feed.listeners.get('EQ|RELIANCE')?.size, 1);
        release();
        assert.equal(broker.feed.listeners.get('EQ|RELIANCE')?.size, 1);
        second();
        assert.equal(broker.feed.listeners.has('EQ|RELIANCE'), false);
        hub.close();
    });
});
