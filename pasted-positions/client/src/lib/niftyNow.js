// The NIFTY 50 table of the JPEG export: the time of the snapshot, the time left to the close, and the day's move
// and range. Times are IST.

import { roundTo } from './columns.js';
import { expiryOrder } from './positions.js';

const IST_OFFSET_MS = 330 * 60_000;
const CLOSE_SECONDS = (15 * 60 + 40) * 60; // 3:40 PM
const NONE = '—';

const clock = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});
const clockWithSeconds = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});
const pointsFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const points = (value) => pointsFormat.format(roundTo(value, 2));
const signed = (value) => `${roundTo(value, 2) > 0 ? '+' : ''}${points(value)}`;

/** "1 hr 15 min" to 3:40 PM IST, or "Market closed" after it and at weekends. */
function timeLeft(now) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const day = ist.getUTCDay();
  const seconds = ist.getUTCHours() * 3600 + ist.getUTCMinutes() * 60 + ist.getUTCSeconds();
  if (day === 0 || day === 6 || seconds > CLOSE_SECONDS) return 'Market closed';
  const minutes = Math.floor((CLOSE_SECONDS - seconds) / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} hr ${minutes % 60} min` : `${minutes} min`;
}

/** "25,901.10 at 10:42 AM", without the time when it isn't known. */
function madeAt(value, at) {
  if (value === null || value === undefined) return NONE;
  return at ? `${points(value)} at ${clock.format(new Date(at))}` : points(value);
}

/**
 * Of the `legs` of one expiry, the first one of `type` the market reaches: the lowest CE strike (NIFTY rising) or
 * the highest PE strike (NIFTY falling), wherever the LTP is.
 */
function firstLeg(legs, type) {
  const before = type === 'CE' ? (a, b) => a.strike < b.strike : (a, b) => a.strike > b.strike;
  return legs.filter((leg) => leg.type === type).reduce((best, leg) => (!best || before(leg, best) ? leg : best), null);
}

/** The nearest expiry of `legs` ('27OCT2026'), which must not be empty. */
function nearestExpiry(legs) {
  return legs.map((leg) => leg.expiry).sort((a, b) => expiryOrder(a) - expiryOrder(b))[0];
}

/**
 * The first CE and PE of the SELL positions `sold` ([{ expiry ('27OCT2026'), strike, type, ltp }]) at the NIFTY
 * `ltp`: in the nearest expiry that has a sold option, the lowest SELL CE strike and the highest SELL PE strike, the
 * first each way the market reaches. They stay put once crossed, so a crossed one shows ITM, however deep.
 * Returns { expiry, CE, PE }, each the leg with `distance` (strike − LTP in points: positive above the LTP, negative
 * below it, whatever the type), `percent` (distance ÷ LTP × 100) and `moneyness` ('OTM', 'ITM', or 'ATM' at the
 * LTP to the paisa: a CE is out of the money above the LTP, a PE below it), or null when no option of that type is
 * sold. Null when the LTP isn't known or nothing is sold. Shared by the header and the JPEG.
 */
export function firstSold(sold, ltp) {
  if (ltp === null || !sold.length) return null;
  const expiry = nearestExpiry(sold);
  const legs = sold.filter((leg) => leg.expiry === expiry);
  const first = (type) => {
    const leg = firstLeg(legs, type);
    if (!leg) return null;
    const distance = leg.strike - ltp;
    const side = roundTo(distance, 2);
    const moneyness = side === 0 ? 'ATM' : (side > 0) === (type === 'CE') ? 'OTM' : 'ITM';
    return { ...leg, distance, percent: (distance / ltp) * 100, moneyness };
  };
  return { expiry, CE: first('CE'), PE: first('PE') };
}

/**
 * CE / PE distance: how far the first BUY strike is from the first SELL strike each way, in the expiry of the first
 * CE / PE (the nearest one that has a sold option). "First" is as for firstSold: the lowest CE strike and the highest
 * PE strike, the first the market reaches going up / down. `sold` and `bought` are the SELL and BUY positions, as
 * firstSold takes them (flips included).
 * CE distance = first SELL CE − first BUY CE, PE distance = first BUY PE − first SELL PE: with NIFTY at 25,600, a CE
 * bought at 25,600 and sold at 26,050 is 450 apart, and so is a PE bought at 25,600 and sold at 25,150. It's negative
 * when the BUY is further out than the SELL (a CE bought above the sold one). It doesn't depend on the LTP.
 * Returns { expiry, CE, PE }, each { buy, sell, distance }: the strikes, null when that side has none in the expiry,
 * and the distance, null unless both are there. Null when nothing is sold. Shared by the header and the JPEG.
 */
export function buySellDistance(sold, bought) {
  if (!sold.length) return null;
  const expiry = nearestExpiry(sold);
  const inExpiry = (legs) => legs.filter((leg) => leg.expiry === expiry);
  const gap = (type) => {
    const sell = firstLeg(inExpiry(sold), type)?.strike ?? null;
    const buy = firstLeg(inExpiry(bought), type)?.strike ?? null;
    if (sell === null || buy === null) return { buy, sell, distance: null };
    return { buy, sell, distance: type === 'CE' ? sell - buy : buy - sell };
  };
  return { expiry, CE: gap('CE'), PE: gap('PE') };
}

/**
 * "24500 PE (-527.00, -2.11%) OTM @ 45.20 LTP": the strike's distance from the NIFTY LTP in points and as a % of it
 * (negative below the LTP, positive above), whether it's out of or in the money, then the option's own LTP when it
 * is known.
 */
function firstAt(leg) {
  if (!leg) return NONE;
  const price = leg.ltp === null || leg.ltp === undefined ? '' : ` @ ${points(leg.ltp)} LTP`;
  return `${leg.strike} ${leg.type} (${signed(leg.distance)}, ${signed(leg.percent)}%) ${leg.moneyness}${price}`;
}

const strikeGap = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });

/**
 * "450 (BUY 25600 CE → SELL 26050 CE)": the CE / PE distance of buySellDistance's `gap` for `type`, or "— (no BUY
 * CE)" when a side is missing.
 */
function distanceAt(gap, type) {
  const side = gap?.[type];
  if (side?.sell === null || side?.sell === undefined) return `${NONE} (no SELL ${type})`;
  if (side.buy === null) return `${NONE} (no BUY ${type})`;
  return `${strikeGap.format(side.distance)} (BUY ${side.buy} ${type} → SELL ${side.sell} ${type})`;
}

/**
 * [label, value] rows for a `daily` update from the server (null while there is none) at `now`.
 * The move is against the previous day's close. `sold` are the SELL positions, as firstSold takes them, for the
 * first CE / PE. With `distance` on, CE / PE distance rows follow them, from `sold` and the BUY positions `bought`.
 */
export function niftyRows(daily, { sold = [], bought = [], distance = false, now = new Date() } = {}) {
  const ltp = daily?.ltp ?? null;
  const first = firstSold(sold, ltp);
  const prevClose = daily?.prevDay?.close ?? null;
  const today = daily?.today ?? null;
  let niftyAt = NONE;
  if (ltp !== null) {
    niftyAt = prevClose
      ? `${points(ltp)}  ${signed(ltp - prevClose)}  (${signed(((ltp - prevClose) / prevClose) * 100)}%)`
      : points(ltp);
  }
  const rows = [
    ['Current Time', clockWithSeconds.format(now)],
    ['Time Left To Market Closing', timeLeft(now)],
    ['Nifty At', niftyAt],
    ['Nifty Made High At', madeAt(today?.high, today?.highAt)],
    ['Nifty Made Low At', madeAt(today?.low, today?.lowAt)],
    ['Nifty Total Range Today', today ? points(today.high - today.low) : NONE],
    ['First CE At', firstAt(first?.CE)],
    ['First PE At', firstAt(first?.PE)],
  ];
  if (distance) {
    const gap = buySellDistance(sold, bought);
    rows.push(['CE Distance', distanceAt(gap, 'CE')], ['PE Distance', distanceAt(gap, 'PE')]);
  }
  return rows;
}
