import {
    IST_TIMEZONE,
    type Exchange,
    type InstrumentKind,
    type OptionType,
    type SymbolDetails,
    type SymbolRow,
    sessionString,
} from '@charting/shared';

/**
 * One tradable (or chartable) instrument, normalized from a broker's instrument master.
 *
 * `ticker` is BROKER-NEUTRAL: built from the instrument's fields, so the same contract has the
 * same ticker on Upstox and Angel One. That is what lets Vela route `NSE:NIFTY` to the
 * priority broker and `ANGEL:NIFTY` to a named one.
 *
 *   index     NIFTY, BANKNIFTY, INDIAVIX, NIFTYIT, SENSEX
 *   equity    RELIANCE, M&M, BAJAJ-AUTO              (NSE EQ series only)
 *   future    NIFTY30DEC25FUT, CRUDEOIL19DEC25FUT    (underlying + ddMMMyy + FUT)
 *   option    NIFTY30DEC2526000CE, GAIL27JAN26167.5PE (underlying + ddMMMyy + strike + CE/PE)
 */
export interface Instrument {
    ticker: string;
    exchange: Exchange;
    kind: InstrumentKind;
    description: string;
    /** Smallest price step in rupees (both brokers publish it in paise). */
    tickSize: number;
    lotSize: number;
    underlying?: string;
    /** `YYYY-MM-DD`, the IST expiry date. */
    expiry?: string;
    strike?: number;
    optionType?: OptionType;
    /** The broker's own handle: Upstox `instrument_key`, Angel `exch_seg|token`. */
    brokerKey: string;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** `2025-12-30` → `30DEC25`. */
export function expiryCode(expiry: string): string {
    const [year, month, day] = expiry.split('-');
    return `${day}${MONTHS[Number(month) - 1] ?? '???'}${(year ?? '').slice(2)}`;
}

/** 26000 → `26000`, 167.5 → `167.5`. */
export function strikeCode(strike: number): string {
    return Number.isInteger(strike) ? String(strike) : String(Number(strike.toFixed(2)));
}

/** Index display names to tickers: `Nifty 50` is NIFTY on both brokers, others are squashed (`NIFTY IT` → NIFTYIT). */
export function indexTicker(name: string): string {
    return name.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Underlying and equity symbols keep `&` and `-` (`M&M`, `BAJAJ-AUTO`). */
export function cleanSymbol(symbol: string): string {
    return symbol.trim().toUpperCase().replace(/[^A-Z0-9&-]/g, '');
}

export function futureTicker(underlying: string, expiry: string): string {
    return `${underlying}${expiryCode(expiry)}FUT`;
}

export function optionTicker(underlying: string, expiry: string, strike: number, type: OptionType): string {
    return `${underlying}${expiryCode(expiry)}${strikeCode(strike)}${type}`;
}

/** Human label for futures/options, e.g. `NIFTY 30 Dec 2025 26000 CE`. */
export function derivativeDescription(underlying: string, expiry: string, strike?: number, type?: OptionType): string {
    const [year, month, day] = expiry.split('-');
    const monthName = (MONTHS[Number(month) - 1] ?? '').toLowerCase().replace(/^./, (c) => c.toUpperCase());
    const date = `${Number(day)} ${monthName} ${year}`;
    return type === undefined || strike === undefined
        ? `${underlying} ${date} Future`
        : `${underlying} ${date} ${strikeCode(strike)} ${type}`;
}

/** Paise (as number or numeric string) to rupees; falls back to ₹0.05 when absent or zero. */
export function paiseToRupees(paise: unknown): number {
    const value = Number(paise);
    return Number.isFinite(value) && value > 0 ? value / 100 : 0.05;
}

export function toSymbolRow(inst: Instrument): SymbolRow {
    return { ticker: inst.ticker, exchange: inst.exchange, kind: inst.kind, description: inst.description };
}

export function toSymbolDetails(inst: Instrument): SymbolDetails {
    const details: SymbolDetails = {
        ...toSymbolRow(inst),
        tickSize: inst.tickSize,
        lotSize: inst.lotSize,
        currency: 'INR',
        timezone: IST_TIMEZONE,
        session: sessionString(inst.exchange),
        hasVolume: inst.kind !== 'index',
    };
    if (inst.underlying !== undefined) details.underlying = inst.underlying;
    if (inst.expiry !== undefined) details.expiry = inst.expiry;
    if (inst.strike !== undefined) details.strike = inst.strike;
    if (inst.optionType !== undefined) details.optionType = inst.optionType;
    return details;
}
