/**
 * Indian market vocabulary shared by both sides: listing venues, instrument kinds,
 * trading sessions and IST calendar helpers.
 *
 * All exchange clocks here are IST (UTC+05:30, no DST), so a fixed offset is exact.
 */

/** Listing venue of an instrument. Used as Vela's listing prefix (`NSE:NIFTY`, `NFO:NIFTY30DEC25FUT`). */
export type Exchange = 'NSE' | 'BSE' | 'NFO' | 'BFO' | 'MCX';

export const EXCHANGES: readonly Exchange[] = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX'];

export type InstrumentKind = 'index' | 'equity' | 'future' | 'option';

export type OptionType = 'CE' | 'PE';

export const IST_TIMEZONE = 'Asia/Kolkata';
export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
export const IST_OFFSET_MS = 330 * MINUTE_MS;

/** Regular trading hours in minutes after IST midnight: `[open, close)`. */
export interface SessionHours {
    open: number;
    close: number;
}

const EQUITY_SESSION: SessionHours = { open: 9 * 60 + 15, close: 15 * 60 + 30 };
/** MCX trades until 23:30, or 23:55 while the US is on daylight time; the wider window covers both. */
const MCX_SESSION: SessionHours = { open: 9 * 60, close: 23 * 60 + 55 };

export function sessionFor(exchange: Exchange): SessionHours {
    return exchange === 'MCX' ? MCX_SESSION : EQUITY_SESSION;
}

/** The session as Vela's `SymbolInfo.session` string, e.g. `'0915-1530'`. */
export function sessionString(exchange: Exchange): string {
    const { open, close } = sessionFor(exchange);
    return `${hhmm(open)}-${hhmm(close)}`;
}

function hhmm(minutes: number): string {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}`;
}

/** Epoch ms of 00:00 IST on the IST calendar day containing `t`. */
export function istMidnight(t: number): number {
    return Math.floor((t + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}

/**
 * Epoch ms of 00:00 UTC on the IST calendar day containing `t`.
 * Vela stamps daily and coarser bars this way: a bar for 17 Dec is `Date.UTC(…, 17)`.
 */
export function istDateStamp(t: number): number {
    return Math.floor((t + IST_OFFSET_MS) / DAY_MS) * DAY_MS;
}

/** `YYYY-MM-DD` of the IST calendar day containing `t`. */
export function istDateKey(t: number): string {
    return new Date(istDateStamp(t)).toISOString().slice(0, 10);
}

/** Epoch ms of `HH:MM` IST on the date `YYYY-MM-DD`. */
export function istTime(dateKey: string, minutesAfterMidnight = 0): number {
    return Date.parse(`${dateKey}T00:00:00Z`) - IST_OFFSET_MS + minutesAfterMidnight * MINUTE_MS;
}

/** `YYYY-MM-DD HH:mm` in IST, the format Angel One's candle API expects. */
export function istDateTime(t: number): string {
    return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}

/** True when `t` falls inside the exchange's regular session on its IST day. */
export function inSession(exchange: Exchange, t: number): boolean {
    const minutes = (t - istMidnight(t)) / MINUTE_MS;
    const { open, close } = sessionFor(exchange);
    return minutes >= open && minutes < close;
}
