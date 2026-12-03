// Booked P&L: the workbook's "Total" sheet lists trades already closed, each with its expiry and P&L. Its rows of the
// positions' nearest expiry are added up, and with the live P&L of the open positions give the net P&L. An amount
// typed by hand can be used instead.

import { expiryCode, PNL_COLUMN_RE } from './positions.js';

/** The sheet's name: "Total", in any case, spaces around it ignored. */
export const TOTAL_SHEET_RE = /^\s*total\s*$/i;

// A P&L column by a longer name ("Net P&L", "Booked PnL") when none is called just P&L
const PNL_LIKE_RE = /(?:^|[^a-z])(?:p\s*[&/]\s*l|pnl)(?![a-z])/i;
const EXPIRY_RE = /expir/i;

/**
 * A P&L cell, or an amount typed by hand, as a number: numbers as they are; text (a column with a stray text cell
 * stays text) read as the server reads numbers: "1,234.50", "₹500", "-12,500", "(2,017.50)" (negative). null when it
 * isn't a number.
 */
export function parseAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let text = value.trim().replace(/[,\s₹]|^rs\.?/gi, '').replace(/^[−–]/, '-');
  const negative = /^\(.*\)$/.test(text);
  if (negative) text = text.slice(1, -1);
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return negative ? -number : number;
}

/** The P&L column: one called just P&L / PnL, else the first whose name has it, not a % one. -1 when there's none. */
function pnlColumn(columns) {
  const exact = columns.findIndex((c) => PNL_COLUMN_RE.test(c.label.trim()) && !c.percent);
  if (exact >= 0) return exact;
  return columns.findIndex((c) => PNL_LIKE_RE.test(c.label) && !c.percent && !/%|percent/i.test(c.label));
}

/**
 * The sum of the P&L cells of a "Total" sheet's rows of `expiry` (Angel's "08DEC2026"), matched by its Expiry column
 * (read as the positions' expiries are: "08-Dec", "08 Dec 2026", "08/12/2026"…). Returns
 * { pnl, rows, blank, expiryLabel, pnlLabel }: `rows` added up, `blank` rows of the expiry with no P&L value (left
 * out). Without an Expiry or P&L column: { missing: ['Expiry', 'P&L'] } (those not found).
 */
export function bookedPnl(table, expiry) {
  const { columns, rows } = table;
  const expiryCol = columns.findIndex((c) => EXPIRY_RE.test(c.label));
  const pnlCol = pnlColumn(columns);
  if (expiryCol < 0 || pnlCol < 0) {
    return { missing: [expiryCol < 0 && 'Expiry', pnlCol < 0 && 'P&L'].filter(Boolean) };
  }
  let pnl = 0;
  let counted = 0;
  let blank = 0;
  for (const row of rows) {
    if (row[expiryCol] === '' || row[expiryCol] === null || expiryCode(row[expiryCol]) !== expiry) continue;
    const value = parseAmount(row[pnlCol]);
    if (value === null) blank += 1;
    else {
      pnl += value;
      counted += 1;
    }
  }
  return { pnl, rows: counted, blank, expiryLabel: columns[expiryCol].label, pnlLabel: columns[pnlCol].label };
}
