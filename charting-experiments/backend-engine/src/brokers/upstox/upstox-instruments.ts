import { type Exchange, type OptionType, istDateKey } from '@charting/shared';
import {
    type Instrument,
    cleanSymbol,
    derivativeDescription,
    futureTicker,
    indexTicker,
    optionTicker,
    paiseToRupees,
} from '../../instruments/instrument.ts';

/** The fields of an Upstox BOD instrument record this project reads. */
export interface UpstoxRow {
    segment?: string;
    instrument_type?: string;
    instrument_key?: string;
    trading_symbol?: string;
    name?: string;
    underlying_symbol?: string;
    expiry?: number;
    strike_price?: number;
    lot_size?: number;
    tick_size?: number;
}

const DERIVATIVE_SEGMENTS: Record<string, Exchange> = { NSE_FO: 'NFO', BSE_FO: 'BFO', MCX_FO: 'MCX' };

/**
 * Map one Upstox record to an Instrument, or null for what is out of scope: BSE equities
 * (their tickers would collide with NSE's), non-EQ equity series, and the currency and
 * NSE-commodity segments.
 *
 * Upstox quirks: `tick_size` is in paise; `expiry` is epoch ms at 15:29:59 IST.
 */
export function fromUpstoxRow(row: UpstoxRow): Instrument | null {
    const key = row.instrument_key;
    const segment = row.segment;
    if (!key || !segment) {
        return null;
    }
    const tickSize = paiseToRupees(row.tick_size);
    const lotSize = row.lot_size && row.lot_size > 0 ? row.lot_size : 1;

    if (segment === 'NSE_INDEX' || segment === 'BSE_INDEX') {
        const symbol = row.trading_symbol ?? row.name;
        if (!symbol) return null;
        return {
            ticker: indexTicker(symbol),
            exchange: segment === 'NSE_INDEX' ? 'NSE' : 'BSE',
            kind: 'index',
            description: row.name ?? symbol,
            tickSize: 0.05,
            lotSize: 1,
            brokerKey: key,
        };
    }
    if (segment === 'NSE_EQ') {
        if (row.instrument_type !== 'EQ' || !row.trading_symbol) return null;
        return {
            ticker: cleanSymbol(row.trading_symbol),
            exchange: 'NSE',
            kind: 'equity',
            description: row.name ?? row.trading_symbol,
            tickSize,
            lotSize,
            brokerKey: key,
        };
    }
    const exchange = DERIVATIVE_SEGMENTS[segment];
    if (!exchange || !row.underlying_symbol || typeof row.expiry !== 'number') {
        return null;
    }
    const underlying = cleanSymbol(row.underlying_symbol);
    const expiry = istDateKey(row.expiry);
    const base = { exchange, tickSize, lotSize, underlying, expiry, brokerKey: key };
    if (row.instrument_type === 'FUT') {
        return { ...base, ticker: futureTicker(underlying, expiry), kind: 'future', description: derivativeDescription(underlying, expiry) };
    }
    if ((row.instrument_type === 'CE' || row.instrument_type === 'PE') && typeof row.strike_price === 'number') {
        const optionType: OptionType = row.instrument_type;
        const strike = row.strike_price;
        return {
            ...base,
            ticker: optionTicker(underlying, expiry, strike, optionType),
            kind: 'option',
            description: derivativeDescription(underlying, expiry, strike, optionType),
            strike,
            optionType,
        };
    }
    return null;
}
