// The expiry P&L summary (what the positions make if NIFTY closes at its LTP on the expiry day, by option type and
// side), shared by the table on screen and the JPEG export. Rows and figures come from legPnl.js, as the live P&L's do.

import { settledValue } from './positions.js';

/** What the P&L is shown in. */
export const EXPIRY_PNL_UNITS = [
  { key: 'points', label: 'Points', title: 'P&L per unit × number of lots' },
  { key: 'qty', label: 'Qty', title: 'P&L per unit × quantity (rupees)' },
];

/**
 * The P&L of every position if NIFTY settled at `spot` on `nearestExpiry`, by option type and side:
 * { CE: { buy, sell }, PE: { buy, sell }, missing, pending }. Each row is settled as settledPnl() does it, so in
 * 'qty' the grand total is the header's Expiry P&L (without the booked P&L). `unit` 'points' divides each row by its
 * lot size: P&L per unit × lots.
 *
 * `entries` runs alongside `positions`, each { buy, pnl, priced } or null; `lotSizeOf(position)` gives a lot size or
 * null, and `lotSizesPending` is true while they load. `pending` is true while NIFTY (`spot` null), a later expiry's
 * first price or a lot size it needs is still to come; `missing` counts the rows left out (no entry price, no live
 * price for a later expiry or, in points, no lot size).
 */
export function expiryPnl(positions, entries, nearestExpiry, spot, unit, lotSizeOf, lotSizesPending) {
  const sums = { CE: { buy: 0, sell: 0 }, PE: { buy: 0, sell: 0 }, missing: 0, pending: spot === null };
  if (sums.pending) return sums;
  positions.forEach((position, i) => {
    if (!position) return;
    const entry = entries[i];
    const { pnl, waiting } = settledValue(position, entry, nearestExpiry, spot);
    const lotSize = unit === 'points' ? lotSizeOf(position) : 1;
    if (waiting) sums.pending = true;
    else if (pnl === null) sums.missing += 1;
    else if (lotSize) sums[position.type][entry.buy ? 'buy' : 'sell'] += pnl / lotSize;
    else if (lotSizesPending) sums.pending = true;
    else sums.missing += 1;
  });
  return sums;
}
