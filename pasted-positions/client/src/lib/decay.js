// The decayed-sells table: SELL positions whose live LTP has fallen more than a chosen % below their sell price,
// shared by the table on screen and the JPEG export.

import { formatCell, roundTo, signClass } from './columns.js';
import { lotsText } from './lots.js';
import { expiryLabel, expiryOrder } from './positions.js';

/** The slider's starting %, before the user moves it. */
export const DECAY_DEFAULT = 60;

const MONEY = { type: 'number', decimals: 2 };
const PERCENT = { type: 'number', decimals: 2, percent: true };
const STRIKE = { type: 'number', decimals: 0 };

/** How much of its sell price a sold option has lost, in %: 100 at an LTP of 0, negative above the sell price. */
export function decayPercent(sellPrice, ltp) {
  return ((sellPrice - ltp) / sellPrice) * 100;
}

/**
 * The SELL rows (flips included) that have decayed more than `threshold` %, most decayed first, with their totals.
 * `positions` and `entries` (the live rows, each { buy, ltp, priced } or null) run alongside each other;
 * `lotSizeOf(position)` gives a row's lot size or null, and `lotSizesPending` is true while the lot sizes load.
 * The decay is compared as shown (to 2 decimals), so a row showing 60.00% isn't "more than 60%".
 *
 * Returns { rows, sells, waiting, missing, noSellPrice, noLotSize, pending, totals }: `rows` are
 * { n, expiry, strike, type, quantity, lots, sellPrice, ltp, decay, pnl, premiumLeft, pointsLeft } (`n` is the
 * pasted row number, `lots` and `pointsLeft` null without a lot size); `sells` counts every SELL row; `waiting`
 * those whose first live price isn't in yet, `missing` those Angel One has no price for, `noSellPrice` those with
 * no Sell Price to measure from, and `noLotSize` the shown rows with no lot size (once the lot sizes have loaded).
 * `pending` is true while a price or the lot sizes are still loading. `totals` adds up lots, P&L, premium left and
 * points left over the shown rows; its `decay` is their P&L ÷ the premium they were sold for, in %.
 */
export function decayedSells(positions, entries, threshold, lotSizeOf, lotSizesPending) {
  const result = { rows: [], sells: 0, waiting: 0, missing: 0, noSellPrice: 0, noLotSize: 0, pending: false };
  positions.forEach((position, i) => {
    const entry = entries[i];
    if (!position || !entry || entry.buy) return;
    result.sells += 1;
    const { sellPrice, quantity } = position;
    if (sellPrice === null || sellPrice <= 0) {
      result.noSellPrice += 1;
      return;
    }
    if (entry.ltp === null) {
      if (entry.priced) result.missing += 1;
      else result.waiting += 1;
      return;
    }
    const decay = decayPercent(sellPrice, entry.ltp);
    if (roundTo(decay, 2) <= threshold) return;
    const lotSize = lotSizeOf(position);
    const lots = lotSize ? quantity / lotSize : null;
    if (lots === null && !lotSizesPending) result.noLotSize += 1;
    result.rows.push({
      n: i + 1,
      expiry: position.expiry,
      strike: position.strike,
      type: position.type,
      quantity,
      lots,
      sellPrice,
      ltp: entry.ltp,
      decay,
      pnl: (sellPrice - entry.ltp) * quantity,
      premiumLeft: entry.ltp * quantity,
      pointsLeft: lots === null ? null : entry.ltp * lots,
    });
  });
  result.rows.sort(
    (a, b) =>
      b.decay - a.decay || expiryOrder(a.expiry) - expiryOrder(b.expiry) || a.strike - b.strike || a.n - b.n,
  );
  result.pending = result.waiting > 0 || (lotSizesPending && result.rows.some((row) => row.lots === null));

  const sum = (key) => result.rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  const sold = result.rows.reduce((total, row) => total + row.sellPrice * row.quantity, 0);
  result.totals = {
    lots: sum('lots'),
    pnl: sum('pnl'),
    premiumLeft: sum('premiumLeft'),
    pointsLeft: sum('pointsLeft'),
    decay: sold ? (sum('pnl') / sold) * 100 : null,
  };
  return result;
}

/** "27 Oct 25,200 PE": the option a row is, for the JPEG export. */
export function optionText(row) {
  return `${expiryLabel(row.expiry)} ${strikeText(row.strike)} ${row.type}`;
}

export const strikeText = (value) => formatCell(value, STRIKE);
export const moneyText = (value) => formatCell(value, MONEY);
export const percentText = (value) => formatCell(value, PERCENT);

/** A row's lots or points left: '…' while the lot sizes load, '—' when there's no lot size for it. */
export function perLotText(value, pending, format) {
  if (value !== null) return format(value);
  return pending ? '…' : '—';
}

/**
 * The cells of a row, in column order after the option itself: lots, sell price, LTP, decay %, P&L, premium left,
 * points left. Each is { key, text, sign } (`sign` is 'pos' / 'neg' for the P&L, '' otherwise).
 */
export function decayCells(row, lotSizesPending) {
  return [
    { key: 'lots', text: perLotText(row.lots, lotSizesPending, lotsText), sign: '' },
    { key: 'sell', text: moneyText(row.sellPrice), sign: '' },
    { key: 'ltp', text: moneyText(row.ltp), sign: '' },
    { key: 'decay', text: percentText(row.decay), sign: '' },
    { key: 'pnl', text: moneyText(row.pnl), sign: signClass(roundTo(row.pnl, 2)) },
    { key: 'premium', text: moneyText(row.premiumLeft), sign: '' },
    { key: 'points', text: perLotText(row.pointsLeft, lotSizesPending, moneyText), sign: '' },
  ];
}

/** The Total row's cells, matching decayCells(): '…' while anything is still loading. */
export function decayTotalCells(decay) {
  const { totals, pending } = decay;
  const text = (value, format) => (pending ? '…' : value === null ? '' : format(value));
  return [
    { key: 'lots', text: text(totals.lots, lotsText), sign: '' },
    { key: 'sell', text: '', sign: '' },
    { key: 'ltp', text: '', sign: '' },
    { key: 'decay', text: text(totals.decay, percentText), sign: '' },
    { key: 'pnl', text: text(totals.pnl, moneyText), sign: pending ? '' : signClass(roundTo(totals.pnl, 2)) },
    { key: 'premium', text: text(totals.premiumLeft, moneyText), sign: '' },
    { key: 'points', text: text(totals.pointsLeft, moneyText), sign: '' },
  ];
}

/** Column headings for decayCells(), with what each means. */
export const DECAY_COLUMNS = [
  { key: 'lots', label: 'Lots', title: 'Quantity ÷ lot size' },
  { key: 'sell', label: 'Sell Price', title: 'The price it was sold at' },
  { key: 'ltp', label: 'LTP', title: 'Live price' },
  { key: 'decay', label: 'Decay %', title: '(Sell Price − LTP) ÷ Sell Price. Total: P&L ÷ premium sold' },
  { key: 'pnl', label: 'P&L', title: 'Made so far: (Sell Price − LTP) × quantity' },
  { key: 'premium', label: 'Premium Left', title: 'Still to make: LTP × quantity (the cost to buy it back now)' },
  { key: 'points', label: 'Points Left', title: 'LTP × lots' },
];
