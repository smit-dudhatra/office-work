import type { Exchange, OptionType } from '@charting/shared';
import {
    type Instrument,
    cleanSymbol,
    derivativeDescription,
    futureTicker,
    indexTicker,
    optionTicker,
    paiseToRupees,
} from '../../instruments/instrument.ts';

/** One row of Angel's OpenAPIScripMaster.json (every value is a string). */
export interface AngelRow {
    token?: string;
    symbol?: string;
    name?: string;
    expiry?: string;
    strike?: string;
    lotsize?: string;
    instrumenttype?: string;
    exch_seg?: string;
    tick_size?: string;
}

const EXCHANGES = new Set<string>(['NSE', 'BSE', 'NFO', 'BFO', 'MCX']);
const FUTURE_TYPES = new Set(['FUTIDX', 'FUTSTK', 'FUTCOM']);
const OPTION_TYPES = new Set(['OPTIDX', 'OPTSTK', 'OPTFUT']);
const MONTHS: Record<string, string> = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12',
};

/** Angel's `30DEC2025` → `2025-12-30`. */
export function parseAngelExpiry(value: string): string | null {
    const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(value.trim().toUpperCase());
    const month = match ? MONTHS[match[2] ?? ''] : undefined;
    return match && month ? `${match[3]}-${month}-${match[1]}` : null;
}

/**
 * Map one Angel row to an Instrument, or null when out of scope (CDS, NCDEX, BSE equities,
 * BSE stock derivatives, non-EQ series, …). `brokerKey` is `exch_seg|token`.
 *
 * Angel quirks: `tick_size` and `strike` are in paise; equities are `SYMBOL-EQ`; an index's
 * `name` (NIFTY, BANKNIFTY, INDIA VIX) matches Upstox's trading symbol, its `symbol` is the
 * display name (Nifty 50); BFO weekly option `symbol`s are irregular, so tickers are rebuilt
 * from the fields.
 */
export function fromAngelRow(row: AngelRow): Instrument | null {
    const segment = row.exch_seg ?? '';
    if (!row.token || !EXCHANGES.has(segment)) {
        return null;
    }
    const exchange = segment as Exchange;
    const brokerKey = `${segment}|${row.token}`;
    const type = row.instrumenttype ?? '';
    const tickSize = paiseToRupees(row.tick_size);
    const lotSize = Math.max(1, Number(row.lotsize) || 1);

    if (type === 'AMXIDX') {
        if ((exchange !== 'NSE' && exchange !== 'BSE') || !row.name) return null;
        return { ticker: indexTicker(row.name), exchange, kind: 'index', description: row.symbol || row.name, tickSize: 0.05, lotSize: 1, brokerKey };
    }
    if (type === '') {
        if (exchange !== 'NSE' || !row.symbol?.endsWith('-EQ')) return null;
        const ticker = cleanSymbol(row.symbol.slice(0, -3));
        return { ticker, exchange, kind: 'equity', description: ticker, tickSize, lotSize, brokerKey };
    }
    const expiry = parseAngelExpiry(row.expiry ?? '');
    if (!expiry || !row.name || (exchange !== 'NFO' && exchange !== 'BFO' && exchange !== 'MCX')) {
        return null;
    }
    // BSE stock derivatives share tickers with NSE's (and Upstox lists none): BFO is index-only.
    if (exchange === 'BFO' && !type.endsWith('IDX')) {
        return null;
    }
    const underlying = cleanSymbol(row.name);
    const base = { exchange, tickSize, lotSize, underlying, expiry, brokerKey };
    if (FUTURE_TYPES.has(type)) {
        return { ...base, ticker: futureTicker(underlying, expiry), kind: 'future', description: derivativeDescription(underlying, expiry) };
    }
    const optionType = row.symbol?.slice(-2);
    const strike = Number(row.strike) / 100;
    if (OPTION_TYPES.has(type) && (optionType === 'CE' || optionType === 'PE') && strike > 0) {
        const ot: OptionType = optionType;
        return {
            ...base,
            ticker: optionTicker(underlying, expiry, strike, ot),
            kind: 'option',
            description: derivativeDescription(underlying, expiry, strike, ot),
            strike,
            optionType: ot,
        };
    }
    return null;
}
