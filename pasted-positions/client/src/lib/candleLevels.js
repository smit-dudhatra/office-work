import { formatCell } from './columns.js';
import { dayLabel, timeLabel } from './daily.js';
import { expiryLabel } from './positions.js';
import { SD_MULTIPLES, sdRows, sdTable } from './stdDev.js';
import { formatLakhs } from './topOi.js';

// The levels drawn on the NIFTY 50 daily candle chart, from a `daily` update (see server/daily.js).

export const NEAR_52W_PCT = 1; // the 52-week high and low are drawn only within this % of the LTP
export const EMA_PERIODS = [5, 21, 252]; // as server/daily.js sends them

const POINTS = { type: 'number', decimals: 2 };
const PERCENT = { type: 'number', decimals: 2, percent: true };

// How each kind of level is drawn: the colour says the period (current, previous or the 52 weeks), the dash the
// span (a day solid, a week dashed); the EMAs, worked out rather than traded, are grey and dash-dotted, and the SD
// lines, worked out from the option prices, purple and long-dashed. The last green day's low (support) and the last
// red day's high (resistance) are round dots, green and red. The OI strikes are wide bands, red for resistance and
// green for support, so they never pass for one of the thin lines.
// Every line is also labelled, so the colour is never the only cue. `cap: 'round'` turns a dash of 0 into a dot.
// (In the legend's order; which style a shared line takes is set by candleLevels.)
export const LEVEL_GROUPS = [
  { key: 'today', label: 'Today', tone: 'current', dash: null },
  { key: 'week', label: 'This week', tone: 'current', dash: '6 4' },
  { key: 'prevDay', label: 'Prev day', tone: 'prev', dash: null },
  { key: 'prevWeek', label: 'Prev week', tone: 'prev', dash: '6 4' },
  { key: 'lastGreen', label: 'Last green low', tone: 'sup', dash: '0 4', cap: 'round' },
  { key: 'lastRed', label: 'Last red high', tone: 'res', dash: '0 4', cap: 'round' },
  { key: 'ema', label: 'EMA', tone: 'ema', dash: '8 3 2 3' },
  { key: 'sd', label: 'SD', tone: 'sd', dash: '12 4' },
  { key: 'year', label: '52-week', tone: 'year', dash: '2 3' },
  { key: 'resistance', label: 'Resistance (CE OI)', tone: 'res', band: true },
  { key: 'support', label: 'Support (PE OI)', tone: 'sup', band: true },
];
export const GROUP_BY_KEY = Object.fromEntries(LEVEL_GROUPS.map((group) => [group.key, group]));

/** How far `value` is from the LTP, in % of the LTP (positive above it). */
export function pctFrom(ltp, value) {
  return ((value - ltp) / ltp) * 100;
}

/**
 * The lines to draw, highest first: [{ key, value, group, parts: [{ key, group, name, value, detail }] }], with the
 * EMAs of `emaPeriods` (those switched on), the previous day's high and low while `prevDayRange` is on, the low of
 * the last green day and the high of the last red day (today not counted) while `greenRed` is on and, given
 * `oi` (a Top OI update, each side most OI first), its strikes: CE as resistance R1–R3 and PE as support S1–S3, 1
 * being the most OI. Given `sd` (standardDeviation()'s state), the LTP ± each of `sdMultiples` (those switched on)
 * SDs, as the Std Deviation table's Upper / Lower; none while it waits for the ATM IV or once the expiry has closed.
 * Levels at the same price (to the paisa)
 * share a line, styled by the first part: the OI strikes', then today's, this week's, the previous day's, the
 * previous week's, the last green / red day's, the EMAs, the SD lines and the 52-week ones. `far` lists the 52-week
 * levels left out because they are more than NEAR_52W_PCT % from the LTP: [{ key, name, value, pct }].
 */
export function candleLevels(
  daily,
  {
    emaPeriods = EMA_PERIODS,
    greenRed = true,
    oi = null,
    prevDayRange = true,
    sd = null,
    sdMultiples = SD_MULTIPLES,
  } = {},
) {
  const { ltp, date, today, prevDay, prevWeek, currentWeek, prevGreen, prevRed, high52Week, low52Week, ema } = daily;
  const levels = [];
  const add = (key, group, name, value, detail) => {
    if (Number.isFinite(value)) levels.push({ key, group, name, value, detail });
  };
  const todayText = dayLabel(date);
  const madeAt = (time) => (time ? `${todayText}, made at ${timeLabel(time)}` : todayText);

  if (oi) {
    for (const [type, prefix, group] of [
      ['CE', 'R', 'resistance'],
      ['PE', 'S', 'support'],
    ]) {
      oi[type].forEach((item, i) => {
        add(
          `${prefix}${i + 1}`,
          group,
          `${prefix}${i + 1} (${formatLakhs(item.oi)})`,
          item.strike,
          `${type} OI rank ${i + 1}, ${expiryLabel(oi.expiry)} expiry`,
        );
      });
    }
  }

  if (today) {
    add('todayHigh', 'today', 'Today High', today.high, madeAt(today.highAt));
    add('todayOpen', 'today', 'Today Open', today.open, todayText);
    add('todayLow', 'today', 'Today Low', today.low, madeAt(today.lowAt));
  }
  if (currentWeek) {
    const span = `${dayLabel(currentWeek.from)} to ${todayText}`;
    add('weekHigh', 'week', 'Week High', currentWeek.high, span);
    add('weekLow', 'week', 'Week Low', currentWeek.low, span);
  }
  if (prevDay) {
    const prevDayText = dayLabel(prevDay.date);
    if (prevDayRange) add('prevDayHigh', 'prevDay', 'Prev Day High', prevDay.high, prevDayText);
    add('prevDayClose', 'prevDay', 'Prev Day Close', prevDay.close, prevDayText);
    if (prevDayRange) add('prevDayLow', 'prevDay', 'Prev Day Low', prevDay.low, prevDayText);
  }
  if (prevWeek) {
    const span = `${dayLabel(prevWeek.from)} to ${dayLabel(prevWeek.to)}`;
    add('prevWeekHigh', 'prevWeek', 'Prev Week High', prevWeek.high, span);
    add('prevWeekClose', 'prevWeek', 'Prev Week Close', prevWeek.close, span);
    add('prevWeekLow', 'prevWeek', 'Prev Week Low', prevWeek.low, span);
  }
  if (greenRed && prevRed) {
    add('lastRedHigh', 'lastRed', 'Last Red High', prevRed.high, `${dayLabel(prevRed.date)}, the last day that closed below its open`);
  }
  if (greenRed && prevGreen) {
    add('lastGreenLow', 'lastGreen', 'Last Green Low', prevGreen.low, `${dayLabel(prevGreen.date)}, the last day that closed above its open`);
  }
  for (const period of emaPeriods) {
    // Null without enough daily closes, so not drawn
    add(`ema${period}`, 'ema', `${period} EMA`, ema?.[period], `${period}-day EMA of the daily closes, with the LTP as today's close`);
  }
  if (sd?.sd) {
    // "ATM IV 15.12% · 5d 6h to 16 Dec"
    const { basis } = sdTable(sd);
    for (const row of sdRows(sd).filter((r) => sdMultiples.includes(r.multiple))) {
      const points = formatCell(row.points, POINTS);
      const odds = `${formatCell(row.probability * 100, PERCENT)} probability NIFTY closes the expiry within ±${row.multiple} SD`;
      add(`sdUp${row.multiple}`, 'sd', `+${row.multiple} SD`, row.upper, `LTP + ${points} pts; ${basis}; ${odds}`);
      add(`sdDown${row.multiple}`, 'sd', `−${row.multiple} SD`, row.lower, `LTP − ${points} pts; ${basis}; ${odds}`);
    }
  }

  const far = [];
  for (const [key, name, level] of [
    ['high52Week', '52W High', high52Week],
    ['low52Week', '52W Low', low52Week],
  ]) {
    if (!level) continue;
    const pct = pctFrom(ltp, level.value);
    if (Math.abs(pct) <= NEAR_52W_PCT) add(key, 'year', name, level.value, `made on ${dayLabel(level.date)}`);
    else far.push({ key, name, value: level.value, pct });
  }

  const byPrice = new Map();
  for (const level of levels) {
    const price = Math.round(level.value * 100);
    const line = byPrice.get(price);
    if (line) line.parts.push(level);
    else byPrice.set(price, { key: level.key, value: level.value, group: level.group, parts: [level] });
  }
  return { lines: [...byPrice.values()].sort((a, b) => b.value - a.value), far };
}

/**
 * Where `ltp` sits in today's range, in %: 0 at today's low, 100 at its high, 50 halfway; held within 0–100. 50 while
 * the high and low are level (the session's first tick). Null before today's candle.
 */
export function rangePct(today, ltp) {
  if (!today || !Number.isFinite(ltp)) return null;
  const range = today.high - today.low;
  if (!(range > 0)) return 50;
  return Math.min(100, Math.max(0, ((ltp - today.low) / range) * 100));
}

/** The range battery's colour at `pct` (0–100): red at 0, through orange to yellow at 50, then to green at 100. */
export function rangeColor(pct) {
  return `hsl(${(pct * 1.2).toFixed(1)} 75% 44%)`;
}

/**
 * Label centres for lines at `ideal` y positions (ascending), at least `gap` apart and within [top, bottom]. A run
 * of labels too close together is spread evenly around the middle of where its lines are, so each label stays as
 * near its line as the others allow. Labels that can't all fit run past `bottom`.
 */
export function spreadLabels(ideal, gap, top, bottom) {
  const place = (ys) => {
    const span = (ys.length - 1) * gap;
    const middle = ys.reduce((sum, y) => sum + y, 0) / ys.length;
    return Math.max(top, Math.min(middle - span / 2, bottom - span));
  };
  const runs = [];
  for (const y of ideal) {
    runs.push({ ys: [y], start: place([y]) });
    while (runs.length > 1) {
      const [a, b] = runs.slice(-2);
      if (a.start + a.ys.length * gap <= b.start) break;
      const ys = [...a.ys, ...b.ys];
      runs.splice(-2, 2, { ys, start: place(ys) });
    }
  }
  return runs.flatMap((run) => run.ys.map((_, i) => run.start + i * gap));
}
