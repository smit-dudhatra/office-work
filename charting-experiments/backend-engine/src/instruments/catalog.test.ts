import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InstrumentCatalog } from './catalog.ts';
import { type Instrument, futureTicker, optionTicker } from './instrument.ts';

const option = (underlying: string, expiry: string, strike: number, type: 'CE' | 'PE'): Instrument => ({
    ticker: optionTicker(underlying, expiry, strike, type),
    exchange: 'NFO', kind: 'option', description: '', tickSize: 0.05, lotSize: 75,
    underlying, expiry, strike, optionType: type, brokerKey: `${underlying}|${expiry}|${strike}|${type}`,
});

const instruments: Instrument[] = [
    { ticker: 'RELIANCE', exchange: 'NSE', kind: 'equity', description: 'Reliance', tickSize: 0.1, lotSize: 1, brokerKey: 'eq1' },
    { ticker: 'NIFTY', exchange: 'NSE', kind: 'index', description: 'Nifty 50', tickSize: 0.05, lotSize: 1, brokerKey: 'idx1' },
    { ticker: futureTicker('NIFTY', '2025-12-30'), exchange: 'NFO', kind: 'future', description: '', tickSize: 0.1, lotSize: 75, underlying: 'NIFTY', expiry: '2025-12-30', brokerKey: 'fut1' },
    { ticker: futureTicker('NIFTY', '2025-11-25'), exchange: 'NFO', kind: 'future', description: '', tickSize: 0.1, lotSize: 75, underlying: 'NIFTY', expiry: '2025-11-25', brokerKey: 'expired' },
    option('NIFTY', '2025-12-23', 26000, 'CE'),
    option('NIFTY', '2025-12-30', 26000, 'PE'),
    option('NIFTY', '2026-01-06', 26000, 'CE'),
    option('RELIANCE', '2025-12-30', 1500, 'CE'),
    { ticker: 'NIFTY', exchange: 'NSE', kind: 'equity', description: 'a clashing row', tickSize: 1, lotSize: 1, brokerKey: 'dup' },
];

describe('InstrumentCatalog', () => {
    const catalog = new InstrumentCatalog(instruments, { optionUnderlyings: ['nifty'], optionExpiries: 2, today: '2025-12-17' });

    it('lists indices, equities, live futures, and options of listed underlyings at their nearest expiries', () => {
        assert.deepEqual(catalog.listed.map((row) => row.ticker), [
            'NIFTY', 'RELIANCE', 'NIFTY30DEC25FUT', 'NIFTY23DEC2526000CE', 'NIFTY30DEC2526000PE',
        ]);
    });

    it('keeps unlisted contracts loadable by ticker, drops expired ones, and keeps the first of a clash', () => {
        assert.equal(catalog.get('nifty06jan2626000ce')?.brokerKey, 'NIFTY|2026-01-06|26000|CE');
        assert.equal(catalog.get('RELIANCE30DEC251500CE')?.kind, 'option');
        assert.equal(catalog.get('NIFTY25NOV25FUT'), undefined);
        assert.equal(catalog.get('NIFTY')?.brokerKey, 'idx1');
        assert.equal(catalog.collisions, 1);
        assert.equal(catalog.size, 7);
    });
});
