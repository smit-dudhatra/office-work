// The moneyness summary (time value and intrinsic value of the positions by option type, BUY + and SELL −), shared
// by the table on screen and the JPEG export.

import { formatCell } from './columns.js';

const MONEYNESS_FORMAT = { type: 'number', decimals: 2 };

/** What the values are multiplied by: the number of lots, or the quantity. */
export const MONEYNESS_UNITS = [
  { key: 'lots', label: 'Lots', title: 'Value × number of lots' },
  { key: 'qty', label: 'Qty', title: 'Value × quantity' },
];

/** What an option is in the money by at NIFTY `spot` (CE: spot − strike, PE: strike − spot), 0 when it isn't. */
export function intrinsicValue(position, spot) {
  return Math.max(0, position.type === 'CE' ? spot - position.strike : position.strike - spot);
}

/** An empty sum: { CE: { time, intrinsic }, PE: { time, intrinsic }, missing, pending }. */
export function emptyMoneyness() {
  return { CE: { time: 0, intrinsic: 0 }, PE: { time: 0, intrinsic: 0 }, missing: 0, pending: false };
}

/** A moneyness figure as shown: '…' while live prices, NIFTY or lot sizes are still loading. */
export function formatMoneyness(sums, value) {
  return sums.pending ? '…' : formatCell(value, MONEYNESS_FORMAT);
}

/**
 * The CE, PE and Total rows, each { key, label, time, intrinsic, total }, where total = time + intrinsic.
 * `sums` is { CE: { time, intrinsic }, PE: { time, intrinsic }, missing, pending }.
 */
export function moneynessRows(sums) {
  const { CE, PE } = sums;
  return [
    { key: 'CE', label: 'CE', ...CE },
    { key: 'PE', label: 'PE', ...PE },
    { key: 'total', label: 'Total', time: CE.time + PE.time, intrinsic: CE.intrinsic + PE.intrinsic },
  ].map((row) => ({ ...row, total: row.time + row.intrinsic }));
}
