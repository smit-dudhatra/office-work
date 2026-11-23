// The P&L simulator: what the positions make if NIFTY closes the nearest expiry at each price from 1% below the
// lowest strike to 1% above the highest, every 50 points. Each close is settled as the Expiry P&L is.

import { formatCell, roundTo } from './columns.js';
import { OTM_EXPIRY_VALUE, settledPnl } from './positions.js';

/** NIFTY strikes are 50 points apart, and so are the closes. */
export const SIMULATOR_STEP = 50;
/** How far below the lowest strike and above the highest the closes go. */
export const SIMULATOR_EDGE = 0.01;

const POINTS = { type: 'number', decimals: 0 };
const PERCENT = { type: 'number', decimals: 2, percent: true };
/** Half a paisa: a P&L closer to zero than this is a breakeven, not a loss. */
const ZERO = 0.005;
const isLoss = (pnl) => pnl < -ZERO;

const toStep = (value) => Math.round(value / SIMULATOR_STEP) * SIMULATOR_STEP;

/**
 * The closes for strikes from `low` to `high`: 1% below `low` to 1% above `high`, each end rounded to the nearest
 * 50, every 50 points. Strikes 24600 and 25950 → 24354 and 26209.5 → 24350, 24400 … 26200.
 */
export function simulatorCloses(low, high) {
  const closes = [];
  const to = toStep(high * (1 + SIMULATOR_EDGE));
  for (let close = toStep(low * (1 - SIMULATOR_EDGE)); close <= to; close += SIMULATOR_STEP) closes.push(close);
  return closes;
}

/**
 * Zones between breakevens, alternately profit and loss, starting in profit when `profitBelow`.
 * Each zone is { from, to }, null for no end (below the first breakeven, or above the last).
 */
function zonesOf(points, profitBelow) {
  const profit = [];
  const loss = [];
  let inProfit = profitBelow;
  let from = null;
  for (const point of [...points, null]) {
    (inProfit ? profit : loss).push({ from, to: point });
    from = point;
    inProfit = !inProfit;
  }
  return { profit, loss };
}

/**
 * The NIFTY closes where the P&L turns between profit and loss, exact, wherever they are (in the table's range or
 * outside it). Returns { points, profit, loss } (points in rising order; profit / loss zones as zonesOf gives them,
 * a P&L of zero counting as profit), or null when no row has a P&L.
 *
 * The P&L only bends where an option of the nearest expiry starts to be worth more than ₹1: CE at strike + 1, PE at
 * strike − 1. Between those it's a straight line, and later expiries add a constant (their live P&L), so each
 * crossing is found exactly by drawing a line between the bends on either side of it, and past the last bend by
 * following its slope.
 */
export function breakevens(positions, entries, nearestExpiry) {
  const pnl = (close) => settledPnl(positions, entries, nearestExpiry, close).pnl;
  if (pnl(0) === null) return null;
  const bends = positions
    .filter((position) => position?.expiry === nearestExpiry)
    .map((position) => position.strike + (position.type === 'CE' ? OTM_EXPIRY_VALUE : -OTM_EXPIRY_VALUE));
  const at = [...new Set([0, ...bends])].sort((a, b) => a - b).map((close) => ({ close, pnl: pnl(close) }));

  const points = [];
  for (let i = 1; i < at.length; i += 1) {
    const [a, b] = [at[i - 1], at[i]];
    if (isLoss(a.pnl) !== isLoss(b.pnl)) {
      points.push(Math.min(b.close, a.close + ((0 - a.pnl) * (b.close - a.close)) / (b.pnl - a.pnl)));
    }
  }
  // Above the last bend the P&L runs on in a straight line: it crosses zero if it's heading for it
  const last = at[at.length - 1];
  const slope = pnl(last.close + 1) - last.pnl;
  if (isLoss(last.pnl) ? slope > 0 : slope < 0) points.push(Math.max(last.close, last.close - last.pnl / slope));

  // A P&L that only touches zero and turns back makes two breakevens at one level: no zone between them
  const near = (point, other) => other !== undefined && Math.abs(point - other) < 0.01;
  const kept = points.filter((point, i) => !near(point, points[i - 1]) && !near(point, points[i + 1]));
  return { points: kept, ...zonesOf(kept, !isLoss(at[0].pnl)) };
}

/** A NIFTY level as shown: whole points. */
export const levelText = (value) => formatCell(value, POINTS);

/** How far `value` is from the LTP, signed: "+2.84%", "-1.03%". */
export function percentFrom(value, ltp) {
  const percent = roundTo(((value - ltp) / ltp) * 100, 2);
  return `${percent > 0 ? '+' : ''}${formatCell(percent, PERCENT)}`;
}

/** "a", "a and b", "a, b and c". */
export function joinAnd(list) {
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : (list[0] ?? '');
}

/** "24,749 – 25,701", "below 24,749", "above 25,701". */
export function zoneText({ from, to }) {
  if (from === null && to === null) return 'every close';
  if (from === null) return `below ${levelText(to)}`;
  if (to === null) return `above ${levelText(from)}`;
  return `${levelText(from)} – ${levelText(to)}`;
}

/**
 * The breakeven range as the header and the simulator show it, with `ltp` the NIFTY LTP (null while unknown):
 * { value, percents, width, none }. `value` is the profit zone(s), e.g. "24,749 – 25,701" or "Above 24,749";
 * `percents` each breakeven's distance from the LTP ("-1.03% / +2.84%"); `width` the distance between the two
 * breakevens as a % of the LTP, when there are two; `none` says why there is no breakeven. The percentages are ''
 * while the LTP is unknown.
 */
export function breakevenText(breakeven, ltp) {
  if (!breakeven.points.length) {
    const none = breakeven.profit.length ? 'no loss at any close' : 'a loss at every close';
    return { value: 'None', percents: '', width: '', none };
  }
  const zones = joinAnd(breakeven.profit.map(zoneText));
  const [lower, upper] = breakeven.points;
  return {
    value: zones.charAt(0).toUpperCase() + zones.slice(1),
    percents: ltp === null ? '' : breakeven.points.map((point) => percentFrom(point, ltp)).join(' / '),
    width:
      ltp === null || breakeven.points.length !== 2
        ? ''
        : formatCell(roundTo(((upper - lower) / ltp) * 100, 2), PERCENT),
    none: '',
  };
}

/**
 * The P&L at every close. `positions` and `entries` are as settledPnl takes them. Returns
 * { low, high, rows: [{ close, pnl }], best, worst, missing, flatBelow, flatAbove, breakeven }: `low` / `high` are
 * the lowest and highest strikes, `pnl` is rounded to the paise (so equal P&Ls compare equal) and null when no row
 * has one, `best` / `worst` are the highest and lowest of them (null when there is none), `missing` counts the rows
 * left out, which is the same at every close (it depends only on the entry prices and the live prices),
 * `flatBelow` / `flatAbove` say the P&L stays as it is at the first / last close for every close past it, and
 * `breakeven` is what breakevens() gives.
 */
export function simulate(positions, entries, nearestExpiry) {
  const strikes = positions.filter(Boolean).map((position) => position.strike);
  const low = Math.min(...strikes);
  const high = Math.max(...strikes);
  let missing = 0;
  const rows = simulatorCloses(low, high).map((close) => {
    const settled = settledPnl(positions, entries, nearestExpiry, close);
    missing = settled.missing;
    return { close, pnl: settled.pnl === null ? null : roundTo(settled.pnl, 2) };
  });
  const values = rows.map((row) => row.pnl).filter((pnl) => pnl !== null);
  // Past the table's ends no option goes in or out of the money (the nearest strike is about 1% inside), so the P&L
  // runs on in a straight line: one point's step tells whether it's flat out there
  const pnl = (close) => settledPnl(positions, entries, nearestExpiry, close).pnl;
  const flat = (a, b) => values.length > 0 && Math.abs(pnl(a) - pnl(b)) < ZERO;
  const [first, last] = [rows[0].close, rows[rows.length - 1].close];
  return {
    low,
    high,
    rows,
    best: values.length ? Math.max(...values) : null,
    worst: values.length ? Math.min(...values) : null,
    missing,
    flatBelow: flat(first - 1, first),
    flatAbove: flat(last, last + 1),
    breakeven: breakevens(positions, entries, nearestExpiry),
  };
}
