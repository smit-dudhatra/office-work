import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aggregateBars, countAtOrBefore, normalizeBars, type Bar } from './bars.ts';
import { istTime } from './market.ts';
import { parseTimeframe } from './timeframes.ts';
import { parseClientMessage } from './protocol.ts';

const at = (h: number, m: number) => istTime('2025-12-17', h * 60 + m);
const bar = (time: number, open: number, high: number, low: number, close: number, volume?: number): Bar =>
    volume === undefined ? { time, open, high, low, close } : { time, open, high, low, close, volume };

describe('normalizeBars', () => {
    it('sorts ascending and keeps the last duplicate', () => {
        const out = normalizeBars([bar(3, 1, 1, 1, 1), bar(1, 1, 1, 1, 1), bar(3, 2, 2, 2, 2)]);
        assert.deepEqual(out.map((b) => [b.time, b.close]), [[1, 1], [3, 2]]);
    });
});

describe('aggregateBars', () => {
    it('folds 1-minute bars into session-anchored 15-minute bars', () => {
        const minutes = [
            bar(at(9, 15), 100, 101, 99, 100.5, 10),
            bar(at(9, 16), 100.5, 103, 100, 102, 5),
            bar(at(9, 29), 102, 102, 98, 99, 1),
            bar(at(9, 30), 99, 99.5, 97, 98, 7),
        ];
        const out = aggregateBars(minutes, parseTimeframe('15')!, 'NSE');
        assert.deepEqual(out, [
            bar(at(9, 15), 100, 103, 98, 99, 16),
            bar(at(9, 30), 99, 99.5, 97, 98, 7),
        ]);
    });

    it('drops bars outside the session and leaves volume off when none is given', () => {
        const out = aggregateBars([bar(at(9, 10), 1, 1, 1, 1), bar(at(9, 15), 2, 3, 1, 2)], parseTimeframe('5')!, 'NSE');
        assert.deepEqual(out, [bar(at(9, 15), 2, 3, 1, 2)]);
    });

    it('folds daily date stamps into Monday weeks', () => {
        const days = [15, 16, 17].map((d) => bar(Date.UTC(2025, 11, d), d, d + 1, d - 1, d, 1));
        const out = aggregateBars(days, parseTimeframe('W')!, 'NSE');
        assert.deepEqual(out, [bar(Date.UTC(2025, 11, 15), 15, 18, 14, 17, 3)]);
    });

    it('counts bars at or before a time', () => {
        const bars = [1, 2, 3].map((t) => bar(t, 1, 1, 1, 1));
        assert.equal(countAtOrBefore(bars, 0), 0);
        assert.equal(countAtOrBefore(bars, 2), 2);
        assert.equal(countAtOrBefore(bars, 9), 3);
    });
});

describe('parseClientMessage', () => {
    it('accepts well-formed messages and rejects the rest', () => {
        assert.deepEqual(parseClientMessage('{"type":"subscribe","id":"a","broker":"upstox","ticker":"NIFTY","timeframe":"5"}'),
            { type: 'subscribe', id: 'a', broker: 'upstox', ticker: 'NIFTY', timeframe: '5' });
        assert.deepEqual(parseClientMessage('{"type":"unsubscribe","id":"a"}'), { type: 'unsubscribe', id: 'a' });
        assert.equal(parseClientMessage('{"type":"subscribe","id":"a","broker":"upstox"}'), null);
        assert.equal(parseClientMessage('not json'), null);
        assert.equal(parseClientMessage('null'), null);
    });
});
