import type { InstrumentKind, SymbolRow } from '@charting/shared';
import { type Instrument, toSymbolRow } from './instrument.ts';

export interface CatalogOptions {
    /** Underlyings whose options are LISTED in the symbol search (all options stay loadable by ticker). */
    optionUnderlyings: readonly string[];
    /** How many of the nearest expiries per underlying to list. */
    optionExpiries: number;
    /** `YYYY-MM-DD` (IST). Contracts that expired before it are dropped. */
    today: string;
}

const KIND_ORDER: Record<InstrumentKind, number> = { index: 0, equity: 1, future: 2, option: 3 };

/**
 * One broker's instruments, by broker-neutral ticker, plus the LISTED subset handed to Vela's
 * symbol search. Vela indexes every listed row in the browser up front (there is no server-side
 * search hook), so the listed set is curated: indices, NSE equities, all futures, and options
 * of a few underlyings at their nearest expiries (~10k rows). Any other contract still loads
 * by explicit ticker, e.g. `UPSTOX:RELIANCE30DEC251500CE`.
 */
export class InstrumentCatalog {
    readonly listed: readonly SymbolRow[];
    /** Tickers that two different broker rows mapped to; the first row won. */
    readonly collisions: number;
    private readonly byTicker = new Map<string, Instrument>();

    constructor(instruments: Iterable<Instrument>, options: CatalogOptions) {
        let collisions = 0;
        for (const inst of instruments) {
            if (inst.expiry !== undefined && inst.expiry < options.today) {
                continue;
            }
            if (this.byTicker.has(inst.ticker)) {
                collisions++;
                continue;
            }
            this.byTicker.set(inst.ticker, inst);
        }
        this.collisions = collisions;
        this.listed = listedRows([...this.byTicker.values()], options);
    }

    get size(): number {
        return this.byTicker.size;
    }

    get(ticker: string): Instrument | undefined {
        return this.byTicker.get(ticker.trim().toUpperCase());
    }
}

function listedRows(instruments: Instrument[], options: CatalogOptions): SymbolRow[] {
    const underlyings = new Set(options.optionUnderlyings.map((u) => u.toUpperCase()));
    const expiriesBySeries = new Map<string, Set<string>>();
    for (const inst of instruments) {
        if (inst.kind === 'option' && inst.underlying && inst.expiry && underlyings.has(inst.underlying)) {
            const series = `${inst.exchange}|${inst.underlying}`;
            const set = expiriesBySeries.get(series) ?? new Set<string>();
            set.add(inst.expiry);
            expiriesBySeries.set(series, set);
        }
    }
    const nearest = new Map<string, Set<string>>();
    for (const [series, expiries] of expiriesBySeries) {
        nearest.set(series, new Set([...expiries].sort().slice(0, options.optionExpiries)));
    }

    const listed = instruments.filter((inst) => {
        if (inst.kind !== 'option') {
            return true;
        }
        const expiries = nearest.get(`${inst.exchange}|${inst.underlying ?? ''}`);
        return expiries !== undefined && inst.expiry !== undefined && expiries.has(inst.expiry);
    });
    listed.sort(compareInstruments);
    return listed.map(toSymbolRow);
}

function compareInstruments(a: Instrument, b: Instrument): number {
    return KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
        || a.exchange.localeCompare(b.exchange)
        || (a.underlying ?? a.ticker).localeCompare(b.underlying ?? b.ticker)
        || (a.expiry ?? '').localeCompare(b.expiry ?? '')
        || (a.strike ?? 0) - (b.strike ?? 0)
        || (a.optionType ?? '').localeCompare(b.optionType ?? '');
}
