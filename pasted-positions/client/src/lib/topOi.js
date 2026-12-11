// The top open interest table: the NIFTY strikes with the most CE OI and the most PE OI, side by side.

import { formatCell } from './columns.js';

const LAKH = 100_000;
const TWO_DECIMALS = { type: 'number', decimals: 2 };
const WHOLE = { type: 'number', decimals: 0 };

/** OI in lakhs, 2 decimals: 2,25,95,625 → "225.96 L". */
export function formatLakhs(oi) {
  return `${formatCell(oi / LAKH, TWO_DECIMALS)} L`;
}

/** The OI as the feed gives it, for hover text: "2,25,95,625". */
export function formatOi(oi) {
  return formatCell(oi, WHOLE);
}

export const OI_ORDERS = [
  { key: 'desc', label: 'Desc', title: 'Most OI first (rank 1 at the top)' },
  { key: 'asc', label: 'Asc', title: 'Least OI of the top strikes first (rank 1 at the bottom)' },
];

/**
 * Rows of the table, [{ rank, CE: { strike, oi } | null, PE: { strike, oi } | null }], from an `oi` update whose
 * CE and PE lists are most OI first. Rank 1 is each side's most OI. 'desc' lists rank 1 first, 'asc' last; a side
 * with fewer strikes than the other is null in the rows it has none for.
 */
export function topOiRows(oi, order) {
  const count = Math.max(oi.CE.length, oi.PE.length);
  const rows = Array.from({ length: count }, (_, i) => ({ rank: i + 1, CE: oi.CE[i] ?? null, PE: oi.PE[i] ?? null }));
  return order === 'asc' ? rows.reverse() : rows;
}
