// The points summary (live LTP × lots by option type and side), shared by the table on screen and the JPEG export.

import { formatCell } from './columns.js';

const POINTS_FORMAT = { type: 'number', decimals: 2 };

/** A points figure as shown: '…' while live prices are still coming in. */
export function formatPoints(points, value) {
  return points.pending ? '…' : formatCell(value, POINTS_FORMAT);
}

/**
 * The CE, PE and Total rows, each { key, label, sell, buy, total }, where total = SELL − BUY.
 * `points` is { CE: { sell, buy }, PE: { sell, buy }, missing, pending }.
 */
export function pointsRows(points) {
  const { CE, PE } = points;
  return [
    { key: 'CE', label: 'CE', ...CE },
    { key: 'PE', label: 'PE', ...PE },
    { key: 'total', label: 'Total', sell: CE.sell + PE.sell, buy: CE.buy + PE.buy },
  ].map((row) => ({ ...row, total: row.sell - row.buy }));
}
