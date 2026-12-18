import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import protobuf from 'protobufjs';
import { decodeAngelPacket } from './angel/angel-feed.ts';
import { type AngelRow, fromAngelRow, parseAngelExpiry } from './angel/angel-instruments.ts';
import { decodeUpstoxFrame } from './upstox/upstox-feed.ts';
import { type UpstoxRow, fromUpstoxRow } from './upstox/upstox-instruments.ts';
import { totp } from '../lib/totp.ts';

// Rows copied from the brokers' real instrument masters (trimmed to the fields read).
const UPSTOX: Record<string, UpstoxRow> = {
    nifty: { segment: 'NSE_INDEX', instrument_type: 'INDEX', instrument_key: 'NSE_INDEX|Nifty 50', trading_symbol: 'NIFTY', name: 'Nifty 50' },
    vix: { segment: 'NSE_INDEX', instrument_type: 'INDEX', instrument_key: 'NSE_INDEX|India VIX', trading_symbol: 'INDIA VIX', name: 'India VIX' },
    reliance: { segment: 'NSE_EQ', instrument_type: 'EQ', instrument_key: 'NSE_EQ|INE002A01018', trading_symbol: 'RELIANCE', name: 'RELIANCE INDUSTRIES LTD', lot_size: 1, tick_size: 10 },
    bseReliance: { segment: 'BSE_EQ', instrument_type: 'A', instrument_key: 'BSE_EQ|INE002A01018', trading_symbol: 'RELIANCE', tick_size: 5 },
    option: { segment: 'NSE_FO', instrument_type: 'CE', instrument_key: 'NSE_FO|59306', underlying_symbol: 'NIFTY', expiry: 1797964199000, strike_price: 28700, lot_size: 65, tick_size: 5 },
    future: { segment: 'MCX_FO', instrument_type: 'FUT', instrument_key: 'MCX_FO|584777', underlying_symbol: 'CRUDEOIL', expiry: 1829068199000, lot_size: 100, tick_size: 100 },
};
const ANGEL: Record<string, AngelRow> = {
    nifty: { token: '99926000', symbol: 'Nifty 50', name: 'NIFTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
    vix: { token: '99926017', symbol: 'India VIX', name: 'INDIA VIX', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
    reliance: { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '10.000000' },
    bseReliance: { token: '500325', symbol: 'RELIANCE', name: 'RELIANCE', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'BSE', tick_size: '5.000000' },
    option: { token: '35352', symbol: 'NIFTY22DEC2628700CE', name: 'NIFTY', expiry: '22DEC2026', strike: '2870000.000000', lotsize: '65', instrumenttype: 'OPTIDX', exch_seg: 'NFO', tick_size: '5.000000' },
    future: { token: '584777', symbol: 'CRUDEOIL17DEC27FUT', name: 'CRUDEOIL', expiry: '17DEC2027', strike: '0.000000', lotsize: '100', instrumenttype: 'FUTCOM', exch_seg: 'MCX', tick_size: '100.000000' },
    bfoWeekly: { token: '1103881', symbol: 'SENSEX27MAR80000CE', name: 'SENSEX', expiry: '25MAR2027', strike: '8000000.000000', lotsize: '25', instrumenttype: 'OPTIDX', exch_seg: 'BFO', tick_size: '5.000000' },
    decimalStrike: { token: '104146', symbol: 'GAIL25JAN27167.5CE', name: 'GAIL', expiry: '25JAN2027', strike: '16750.000000', lotsize: '3550', instrumenttype: 'OPTSTK', exch_seg: 'NFO', tick_size: '1.000000' },
};

describe('instrument masters → broker-neutral tickers', () => {
    it('gives the same contract the same ticker on both brokers', () => {
        for (const name of ['nifty', 'vix', 'reliance', 'option', 'future']) {
            const upstox = fromUpstoxRow(UPSTOX[name]!);
            const angel = fromAngelRow(ANGEL[name]!);
            assert.ok(upstox && angel, name);
            const { brokerKey: _u, description: _ud, ...u } = upstox;
            const { brokerKey: _a, description: _ad, ...a } = angel;
            assert.deepEqual(u, a, name);
        }
    });

    it('builds tickers from fields and converts paise', () => {
        assert.equal(fromUpstoxRow(UPSTOX['vix']!)?.ticker, 'INDIAVIX');
        assert.deepEqual(
            { ...fromUpstoxRow(UPSTOX['option']!) },
            {
                ticker: 'NIFTY22DEC2628700CE', exchange: 'NFO', kind: 'option', description: 'NIFTY 22 Dec 2026 28700 CE',
                tickSize: 0.05, lotSize: 65, underlying: 'NIFTY', expiry: '2026-12-22', strike: 28700, optionType: 'CE', brokerKey: 'NSE_FO|59306',
            },
        );
        assert.equal(fromAngelRow(ANGEL['reliance']!)?.tickSize, 0.1);
        assert.equal(fromAngelRow(ANGEL['future']!)?.ticker, 'CRUDEOIL17DEC27FUT');
        assert.equal(fromAngelRow(ANGEL['bfoWeekly']!)?.ticker, 'SENSEX25MAR2780000CE');
        assert.equal(fromAngelRow(ANGEL['decimalStrike']!)?.ticker, 'GAIL25JAN27167.5CE');
    });

    it('leaves out BSE equities and BSE stock derivatives, whose tickers would collide with NSE', () => {
        assert.equal(fromUpstoxRow(UPSTOX['bseReliance']!), null);
        assert.equal(fromAngelRow(ANGEL['bseReliance']!), null);
        assert.equal(fromAngelRow({ token: '1159046', symbol: 'CDSL29DEC261320CE', name: 'CDSL', expiry: '29DEC2026', strike: '132000.000000', lotsize: '475', instrumenttype: 'OPTSTK', exch_seg: 'BFO', tick_size: '5.000000' }), null);
    });

    it('parses Angel expiries', () => {
        assert.equal(parseAngelExpiry('30DEC2025'), '2025-12-30');
        assert.equal(parseAngelExpiry(''), null);
        assert.equal(parseAngelExpiry('31XYZ2025'), null);
    });
});

describe('feed decoders', () => {
    it('decodes Upstox V3 protobuf frames (index, market and ltpc-only feeds)', () => {
        const root = protobuf.loadSync(fileURLToPath(new URL('./upstox/MarketDataFeedV3.proto', import.meta.url)));
        const FeedResponse = root.lookupType('com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse');
        const frame = FeedResponse.encode(FeedResponse.fromObject({
            type: 1,
            feeds: {
                'NSE_INDEX|Nifty 50': { fullFeed: { indexFF: { ltpc: { ltp: 25184.35, ltt: 1766000000123, cp: 25071.95 } } } },
                'NSE_EQ|INE002A01018': { fullFeed: { marketFF: { ltpc: { ltp: 1480.5, ltt: 1766000000456 }, vtt: 12345 } } },
                'NSE_FO|59306': { ltpc: { ltp: 99, ltt: 1766000000789 } },
                'NSE_FO|1': { ltpc: { ltp: 0 } },
            },
        })).finish();
        const ticks = decodeUpstoxFrame(frame);
        assert.deepEqual(Object.fromEntries(ticks), {
            'NSE_INDEX|Nifty 50': { time: 1766000000123, price: 25184.35 },
            'NSE_EQ|INE002A01018': { time: 1766000000456, price: 1480.5, dayVolume: 12345 },
            'NSE_FO|59306': { time: 1766000000789, price: 99 },
        });
    });

    it('decodes Angel SmartStream QUOTE packets (little-endian, paise)', () => {
        const packet = Buffer.alloc(123);
        packet.writeUInt8(2, 0); // QUOTE
        packet.writeUInt8(2, 1); // NSE_FO
        packet.write('35352', 2, 'ascii');
        packet.writeBigInt64LE(1766000000000n, 35);
        packet.writeBigInt64LE(12345n, 43);
        packet.writeBigInt64LE(987654n, 67);
        assert.deepEqual(decodeAngelPacket(packet), {
            mode: 2,
            brokerKey: 'NFO|35352',
            tick: { time: 1766000000000, price: 123.45, dayVolume: 987654 },
        });
        assert.equal(decodeAngelPacket(Buffer.alloc(10)), null);
    });
});

describe('totp', () => {
    it('matches the RFC 6238 SHA-1 test vectors', () => {
        // base32 of the ASCII secret "12345678901234567890"
        const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
        assert.equal(totp(secret, 59_000, 8), '94287082');
        assert.equal(totp(secret, 1_111_111_109_000, 8), '07081804');
        assert.equal(totp(secret, 1_234_567_890_000, 8), '89005924');
        assert.equal(totp(secret, 59_000), '287082');
    });
});
