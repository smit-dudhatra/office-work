// The live P&L summary (the Live P&L of the positions by option type and side), shared by the table on screen and
// the JPEG export. Its rows and figures are the expiry P&L summary's too (expiryPnl.js).

import { formatCell, roundTo, signClass } from './columns.js';

const PNL_FORMAT = { type: 'number', decimals: 2 };

/**
 * The Live P&L of every position (`entries` from the table's live rows, flips included) by option type and side:
 * { CE: { buy, sell }, PE: { buy, sell }, missing, pending }. `pending` is true while a row is still waiting for its
 * first price; `missing` counts rows with a price but no P&L (Angel One has no price for it, or the sheet has no
 * entry price), which are left out.
 */
export function legPnl(positions, entries) {
  const sums = { CE: { buy: 0, sell: 0 }, PE: { buy: 0, sell: 0 }, missing: 0, pending: false };
  positions.forEach((position, i) => {
    if (!position) return;
    const entry = entries[i];
    if (entry.pnl !== null) sums[position.type][entry.buy ? 'buy' : 'sell'] += entry.pnl;
    else if (!entry.priced) sums.pending = true;
    else sums.missing += 1;
  });
  return sums;
}

/**
 * A P&L as shown, { text, sign }: to the paise with + for a profit and - for a loss, and 'pos' / 'neg' for its colour
 * ('' at 0.00).
 */
export function pnlFigure(value) {
  const rounded = roundTo(value, PNL_FORMAT.decimals);
  return { text: `${rounded > 0 ? '+' : ''}${formatCell(rounded, PNL_FORMAT)}`, sign: signClass(rounded) };
}

/** A P&L of `sums` as pnlFigure() gives it; '…' while live prices are still coming in. */
export function legPnlFigure(sums, value) {
  return sums.pending ? { text: '…', sign: '' } : pnlFigure(value);
}

/**
 * The CE, PE and Total rows, each { key, label, buy, sell, total }, where total = BUY + SELL.
 * `sums` is { CE: { buy, sell }, PE: { buy, sell }, missing, pending }.
 */
export function legPnlRows(sums) {
  const { CE, PE } = sums;
  return [
    { key: 'CE', label: 'CE', ...CE },
    { key: 'PE', label: 'PE', ...PE },
    { key: 'total', label: 'Total', buy: CE.buy + PE.buy, sell: CE.sell + PE.sell },
  ].map((row) => ({ ...row, total: row.buy + row.sell }));
}
