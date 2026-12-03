// The standard deviation (expected move) of NIFTY 50 to the nearest expiry, and the probabilities on that expiry,
// shared by the tables on screen and the JPEG export.
//
// 1 SD = NIFTY LTP × ATM IV × √(calendar days to expiry ÷ 365): the move the option prices expect. NIFTY at the
// expiry is taken as normally distributed around the LTP with that SD, so it closes within ±1 SD 68.27% of the time
// and within ±2 SD 95.45%, and every other probability here comes from the same curve.

import { formatCell } from './columns.js';
import { expiryLabel, expiryOrder } from './positions.js';
import { joinAnd, levelText, zoneText } from './simulator.js';

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const YEAR_DAYS = 365;
/** Strikes near the money are 50 points apart: an IV further than this from the LTP isn't the ATM one. */
const ATM_STEP = 50;
const STRIKE_RE = /^(\d+(?:\.\d+)?)(CE|PE)$/;
export const SD_MULTIPLES = [1, 2];

const PRICE = { type: 'number', decimals: 2 };
const PERCENT = { type: 'number', decimals: 2, percent: true };
const WAITING = '…';
const NONE = '—';

/** The session's end, 3:40 PM IST, as the rest of the app has it: the time to expiry runs to it. */
const CLOSE = { hour: 15, minute: 40, text: '3:40 PM' };

/** When an expiry ("08DEC2026") ends: 3:40 PM IST that day, in ms. */
export function expiryTime(code) {
  const order = expiryOrder(code);
  const [year, month, day] = [Math.floor(order / 10_000), Math.floor(order / 100) % 100, order % 100];
  return Date.UTC(year, month - 1, day, CLOSE.hour, CLOSE.minute) - IST_OFFSET_MS;
}

/** Calendar days from `now` (ms) to the expiry's close; 0 once it has passed. */
export function daysToExpiry(code, now) {
  return Math.max(0, expiryTime(code) - now) / DAY_MS;
}

/** "5d 6h", "6h 20m", "20m", or "<1m" in the last minute. */
export function timeLeftText(days) {
  const minutes = Math.floor(days * 24 * 60);
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m` : '<1m';
}

/**
 * The ATM IV of an expiry's greeks (`strikes`: { '25650CE': { delta, iv } }, IV in percent) at the NIFTY `ltp`: of
 * the strikes with an IV, the one nearest the LTP (level, the one with both a CE and a PE IV, then the lower), its
 * IV the average of its CE's and PE's, or the one it has. Returns { strike, ce, pe, iv } (ce / pe null when
 * missing), or null while no strike within 50 points of the LTP has an IV.
 */
export function atmIv(strikes, ltp) {
  if (!strikes || ltp === null) return null;
  const byStrike = new Map();
  for (const [key, greeks] of Object.entries(strikes)) {
    const [, strike, type] = key.match(STRIKE_RE) ?? [];
    if (!strike || !(greeks?.iv > 0)) continue;
    const at = Number(strike);
    if (!byStrike.has(at)) byStrike.set(at, { strike: at, ce: null, pe: null });
    byStrike.get(at)[type === 'CE' ? 'ce' : 'pe'] = greeks.iv;
  }
  const distance = (entry) => Math.abs(entry.strike - ltp);
  const single = (entry) => (entry.ce !== null && entry.pe !== null ? 0 : 1);
  const [best] = [...byStrike.values()]
    .filter((entry) => distance(entry) <= ATM_STEP)
    .sort((a, b) => distance(a) - distance(b) || single(a) - single(b) || a.strike - b.strike);
  if (!best) return null;
  const ivs = [best.ce, best.pe].filter((iv) => iv !== null);
  return { ...best, iv: ivs.reduce((sum, iv) => sum + iv, 0) / ivs.length };
}

/** The standard normal CDF Φ(z) (Abramowitz & Stegun 7.1.26, within 1.5 × 10⁻⁷). */
export function normalCdf(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** The probability (0–1) NIFTY closes between `from` and `to` (null: no end there), 1 SD being `sd` around `ltp`. */
export function probabilityBetween(from, to, ltp, sd) {
  const below = (level) => normalCdf((level - ltp) / sd);
  return (to === null ? 1 : below(to)) - (from === null ? 0 : below(from));
}

/**
 * The expected move to `expiry` (its end, 3:40 PM IST) from the NIFTY `ltp` with the ATM IV of `atm` (atmIv()'s
 * result, null while unknown), at `now` (ms). `first` is firstSold() of the expiry's SELL legs (null when none),
 * `breakeven` what breakevens() gives (null without entry prices). Returns { expiry, ltp, atm, days, sd, first,
 * breakeven, expired, waiting }: `sd` is 1 SD in points (null while waiting or once expired), `waiting` is true
 * while NIFTY's LTP or the ATM IV isn't in yet.
 */
export function standardDeviation({ expiry, ltp, atm, now, first = null, breakeven = null }) {
  const days = daysToExpiry(expiry, now);
  const expired = days === 0;
  const waiting = !expired && (ltp === null || atm === null);
  const sd = expired || waiting ? null : ltp * (atm.iv / 100) * Math.sqrt(days / YEAR_DAYS);
  return { expiry, ltp, atm, days, sd, first, breakeven, expired, waiting };
}

/** One row per SD multiple: { multiple, points, percent, lower, upper, probability } (probability 0–1). */
export function sdRows({ ltp, sd }) {
  return SD_MULTIPLES.map((multiple) => ({
    multiple,
    points: multiple * sd,
    percent: ((multiple * sd) / ltp) * 100,
    lower: ltp - multiple * sd,
    upper: ltp + multiple * sd,
    probability: 2 * normalCdf(multiple) - 1,
  }));
}

const price = (value) => formatCell(value, PRICE);
const percent = (fraction) => formatCell(fraction * 100, PERCENT);
const sdsText = (level, ltp, sd) => {
  const away = Number(((level - ltp) / sd).toFixed(2)) || 0;
  return `${away > 0 ? '+' : ''}${away.toFixed(2)}`;
};

/**
 * What the SD table says, for the screen and the JPEG: { basis, title, rows: [{ key, label, points, lower, upper,
 * probability }] } as text. `basis` is the short line under the table's name ("ATM IV 14.72% · 5d 6h to 08 Dec"),
 * `title` the long form of it.
 */
export function sdTable(state) {
  const expiry = expiryLabel(state.expiry);
  const blank = (text) =>
    SD_MULTIPLES.map((multiple) => ({
      key: multiple,
      label: `${multiple} SD`,
      points: text,
      lower: text,
      upper: text,
      probability: text,
    }));
  if (state.expired) {
    return { basis: `${expiry} expiry closed`, title: `The ${expiry} expiry closed at ${CLOSE.text}.`, rows: blank(NONE) };
  }
  if (state.waiting) {
    const what = state.ltp === null ? 'NIFTY LTP' : `ATM IV of ${expiry}`;
    return { basis: `Waiting for the ${what}`, title: '', rows: blank(WAITING) };
  }
  const { atm, days } = state;
  const ivs = [atm.ce !== null && `CE ${formatCell(atm.ce, PERCENT)}`, atm.pe !== null && `PE ${formatCell(atm.pe, PERCENT)}`]
    .filter(Boolean)
    .join(', ');
  return {
    basis: `ATM IV ${formatCell(atm.iv, PERCENT)} · ${timeLeftText(days)} to ${expiry}`,
    title:
      `ATM IV ${formatCell(atm.iv, PERCENT)}: the ${levelText(atm.strike)} strike's (${ivs}). ` +
      `${days.toFixed(2)} calendar days to the ${expiry} expiry (${CLOSE.text}). ` +
      `1 SD = NIFTY ${price(state.ltp)} × IV × √(days ÷ 365).`,
    rows: sdRows(state).map((row) => ({
      key: row.multiple,
      label: `${row.multiple} SD`,
      points: `${price(row.points)} (${formatCell(row.percent, PERCENT)})`,
      lower: price(row.lower),
      upper: price(row.upper),
      probability: percent(row.probability),
    })),
  };
}

/**
 * What the probabilities table says: { heading, rows: [{ key, label, level, sds, probability, title }] } as text.
 * Rows: the first SELL CE ending in the money (NIFTY closing above it), the first SELL PE (below it), and, with entry
 * prices, a profit (NIFTY closing in the breakevens' profit zone). `sds` is how many SDs the level is from the LTP,
 * signed (below negative); for the profit row, each breakeven's.
 */
export function probabilityTable(state) {
  const expiry = expiryLabel(state.expiry);
  const ready = !state.waiting && !state.expired;
  const filler = state.expired ? NONE : WAITING;
  const rows = [];

  for (const type of ['CE', 'PE']) {
    const leg = state.first?.[type] ?? null;
    const above = type === 'CE';
    if (!leg) {
      rows.push({ key: type, label: `First ${type}`, level: `no SELL ${type}`, sds: '', probability: NONE, title: '' });
      continue;
    }
    const level = `${above ? 'above' : 'below'} ${levelText(leg.strike)}`;
    rows.push({
      key: type,
      label: `First ${type}`,
      level,
      sds: ready ? sdsText(leg.strike, state.ltp, state.sd) : filler,
      probability: ready
        ? percent(above ? probabilityBetween(leg.strike, null, state.ltp, state.sd) : probabilityBetween(null, leg.strike, state.ltp, state.sd))
        : filler,
      title: `Probability NIFTY closes ${expiry} ${level}, so the ${levelText(leg.strike)} ${type} you sold ends in the money`,
    });
  }

  const { breakeven } = state;
  if (breakeven) {
    const zones = breakeven.profit.length ? joinAnd(breakeven.profit.map(zoneText)) : 'none';
    const chance = () =>
      breakeven.profit.reduce((sum, zone) => sum + probabilityBetween(zone.from, zone.to, state.ltp, state.sd), 0);
    // With the Total sheet's booked P&L added to the expiry P&L, the breakevens (and so the profit zone) include it
    const booked = (breakeven.booked ?? null) !== null;
    rows.push({
      key: 'profit',
      label: booked ? 'Profit + booked' : 'Profit',
      level: zones.charAt(0).toUpperCase() + zones.slice(1),
      sds: ready ? breakeven.points.map((point) => sdsText(point, state.ltp, state.sd)).join(' / ') : filler,
      probability: ready ? percent(Math.min(1, Math.max(0, chance()))) : filler,
      title:
        `Probability NIFTY closes ${expiry} in the profit zone (${zones}), where the expiry P&L` +
        `${booked ? ' with the booked P&L added' : ''} is a profit; SD away is each breakeven's`,
    });
  }
  return { heading: `On expiry · ${expiry}`, rows };
}
