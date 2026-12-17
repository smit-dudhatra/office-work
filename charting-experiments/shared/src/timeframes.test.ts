import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { istTime } from './market.ts';
import { alignFetchStart, bucketStart, parseTimeframe, timeframeLabel } from './timeframes.ts';

describe('parseTimeframe', () => {
    const cases: Array<[string, string | null]> = [
        ['1', '1'], ['5', '5'], ['60', '60'], ['15m', '15'], ['1h', '60'], ['4H', '240'],
        ['D', 'D'], ['1D', 'D'], ['1d', 'D'], ['1440', 'D'],
        ['W', 'W'], ['1w', 'W'], ['2W', '2W'], ['10080', 'W'],
        ['M', 'M'], ['1M', 'M'], ['3M', '3M'], ['12M', '12M'], ['1Y', '12M'], ['43200', 'M'],
        ['2D', null], ['1S', null], ['5s', null], ['0', null], ['', null], ['abc', null], ['2000', null],
    ];
    for (const [raw, label] of cases) {
        it(`${JSON.stringify(raw)} -> ${label}`, () => {
            const tf = parseTimeframe(raw);
            assert.equal(tf === null ? null : timeframeLabel(tf), label);
        });
    }
});

describe('bucketStart', () => {
    const day = '2025-12-17'; // a Wednesday
    const t = (h: number, m: number) => istTime(day, h * 60 + m);

    it('anchors intraday buckets to the 09:15 NSE open', () => {
        const hour = parseTimeframe('60')!;
        assert.equal(bucketStart(hour, t(9, 15), 'NSE'), t(9, 15));
        assert.equal(bucketStart(hour, t(10, 14), 'NSE'), t(9, 15));
        assert.equal(bucketStart(hour, t(10, 15), 'NSE'), t(10, 15));
        assert.equal(bucketStart(hour, t(15, 29), 'NSE'), t(15, 15));
        assert.equal(bucketStart(parseTimeframe('75')!, t(11, 50), 'NFO'), t(11, 45));
    });

    it('rejects ticks outside the session', () => {
        const five = parseTimeframe('5')!;
        assert.equal(bucketStart(five, t(9, 14), 'NSE'), null);
        assert.equal(bucketStart(five, t(15, 30), 'NSE'), null);
        assert.equal(bucketStart(five, t(9, 0), 'MCX'), t(9, 0));
        assert.equal(bucketStart(five, t(23, 40), 'MCX'), t(23, 40));
    });

    it('stamps date buckets at 00:00 UTC of the IST date', () => {
        const midnightUtc = Date.UTC(2025, 11, 17);
        assert.equal(bucketStart(parseTimeframe('D')!, t(9, 15), 'NSE'), midnightUtc);
        // 00:10 IST on the 17th is still the 16th in UTC, but the 17th in India.
        assert.equal(bucketStart(parseTimeframe('D')!, t(0, 10), 'NSE'), midnightUtc);
        // A broker's daily candle stamped 00:00 IST lands on the same date.
        assert.equal(bucketStart(parseTimeframe('D')!, istTime(day), 'NSE'), midnightUtc);
    });

    it('starts weeks on Monday and months on the 1st', () => {
        assert.equal(bucketStart(parseTimeframe('W')!, t(12, 0), 'NSE'), Date.UTC(2025, 11, 15));
        assert.equal(bucketStart(parseTimeframe('M')!, t(12, 0), 'NSE'), Date.UTC(2025, 11, 1));
        assert.equal(bucketStart(parseTimeframe('3M')!, t(12, 0), 'NSE'), Date.UTC(2025, 9, 1));
        assert.equal(bucketStart(parseTimeframe('12M')!, t(12, 0), 'NSE'), Date.UTC(2025, 0, 1));
    });

    it('aligns fetch windows to IST midnight of the bucket start', () => {
        assert.equal(alignFetchStart(parseTimeframe('5')!, t(13, 7), 'NSE'), istTime(day));
        assert.equal(alignFetchStart(parseTimeframe('W')!, t(13, 7), 'NSE'), istTime('2025-12-15'));
    });
});
