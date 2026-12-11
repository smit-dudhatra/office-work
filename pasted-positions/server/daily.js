import { dailyCandles, minuteCandles, nseQuote } from './angel.js';
import { feedStatus, onSourceChange, sourceInfo, watch } from './feed.js';
import { inSession, istDate, marketOpen } from './market.js';
import { NIFTY_INDEX_KEY, upstoxConfigured, upstoxDailyCandles, upstoxMinuteCandles } from './upstox.js';

// Daily analysis of NIFTY 50 for the browser: past daily candles (loaded once a day) against today's candle,
// which moves tick by tick on the live feed. Upstox is the source, Angel One the fallback for both. Upstox sends
// a snapshot of today's candle when it subscribes, so the last session shows when the market is closed; on Angel
// one REST quote does that. Server-sent events: `status` and `daily`.

const NIFTY_TOKEN = '99926000'; // NIFTY 50 index on NSE (Angel One)
const ANGEL_CHUNK_DAYS = 1990; // an Angel daily-candle request covers at most 2000 days
const UPSTOX_CHUNK_DAYS = 3600; // an Upstox one covers at most ten years
const HISTORY_YEARS = 32; // for the all-time high
const CANDLE_GAP_MS = 400; // candle requests: three a second
const RETRY_MS = 30_000;
const PUSH_MS = 250; // at most four updates a second
const STATUS_CHECK_MS = 30_000; // notices the market opening or closing
const HEARTBEAT_MS = 15_000;
const MINUTE_RETRY_MS = 60_000; // minute candles at most once a minute
export const EMA_PERIODS = [5, 21, 252];

const clients = new Set(); // { res }
let status = { state: 'connecting', message: '' };
let problem = null; // { state, message } when the candles or the first quote couldn't be loaded
let history = null; // { candles, loadedOn }
let today = null; // { date, time, ltp, open, high, low }, the high and low as the feed gives them
// Today's high and low over the session only (9:15:00 AM to 3:40:00 PM IST, so not the pre-open), and when each was
// made (ms): `seen` from the LTP of the ticks in the session, `minute` from the day's 1-minute candles in it. Each is
// { date, high, highAt, low, lowAt }, the values null while the session has none; `minute.feed` is the feed's
// { high, low } when the candles were asked for.
let seen = null;
let minute = null;
let minuteFetchedAt = 0;
let minuteLoading = false;
let latest = null; // last `daily` payload
let starting = null;
let retryTimer = null;
let pushTimer = null;
let statusTimer = null;

const ltpListeners = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The latest NIFTY 50 LTP (null before the first tick or quote). */
export function niftyLtp() {
  return today?.ltp ?? null;
}

/** Calls `listener(ltp)` on every NIFTY 50 price the daily analysis gets; returns a function that stops it. */
export function onNiftyLtp(listener) {
  ltpListeners.add(listener);
  return () => ltpListeners.delete(listener);
}

/** Monday of the week of a "2026-10-30" date. */
function weekStart(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** EMA of `closes` (oldest first, seeded with the average of the first `period`) carried on to `ltp`. */
function liveEma(closes, period, ltp) {
  if (closes.length < period) return null;
  const alpha = 2 / (period + 1);
  let ema = closes.slice(0, period).reduce((sum, close) => sum + close, 0) / period;
  for (const close of closes.slice(period)) ema += alpha * (close - ema);
  return ema + alpha * (ltp - ema);
}

/**
 * The levels the daily table compares the LTP with. `candles` are past daily candles, oldest first (any for
 * today's date are ignored); `now` is today's candle so far, { date, ltp, open, high, low, highAt?, lowAt? },
 * `highAt` / `lowAt` being when the high and low were made (ms).
 */
export function analyseDaily(candles, now) {
  const past = candles.filter((candle) => candle.date < now.date);
  const prevDay = past.at(-1) ?? null;

  const thisWeek = weekStart(now.date);
  const earlier = past.filter((candle) => weekStart(candle.date) < thisWeek);
  const lastWeek = earlier.length ? weekStart(earlier.at(-1).date) : null;
  const week = earlier.filter((candle) => weekStart(candle.date) === lastWeek);

  const green = past.findLast((candle) => candle.close > candle.open);
  const red = past.findLast((candle) => candle.close < candle.open);
  const athBefore = past.reduce((top, candle) => (!top || candle.high > top.high ? candle : top), null);
  // Before the open, Angel can report zeros for the day's open / high / low
  const candle = now.open > 0 && now.high > 0 && now.low > 0 ? { open: now.open, high: now.high, low: now.low } : null;
  const newHigh = candle && (!athBefore || candle.high > athBefore.high);
  // After the same date a year back; as on NSE, today's high and low count towards the 52-week high and low
  const yearAgo = `${Number(now.date.slice(0, 4)) - 1}${now.date.slice(4)}`;
  const year = past.filter((c) => c.date > yearAgo);
  const yearHigh = year.reduce((top, c) => (!top || c.high > top.high ? c : top), null);
  const yearLow = year.reduce((bottom, c) => (!bottom || c.low < bottom.low ? c : bottom), null);
  const newYearHigh = candle && (!yearHigh || candle.high > yearHigh.high);
  const newLow = candle && (!yearLow || candle.low < yearLow.low);
  // This calendar week so far: its past days and today
  const weekSoFar = [...past.filter((c) => weekStart(c.date) === thisWeek), ...(candle ? [{ date: now.date, ...candle }] : [])];
  const closes = past.map((c) => c.close);

  return {
    date: now.date,
    ltp: now.ltp,
    today: candle && { ...candle, highAt: now.highAt ?? null, lowAt: now.lowAt ?? null },
    prevDay: prevDay && { date: prevDay.date, open: prevDay.open, high: prevDay.high, low: prevDay.low, close: prevDay.close },
    prevWeek: week.length
      ? {
          from: week[0].date,
          to: week.at(-1).date,
          high: Math.max(...week.map((c) => c.high)),
          low: Math.min(...week.map((c) => c.low)),
          close: week.at(-1).close,
        }
      : null,
    currentWeek: weekSoFar.length
      ? {
          from: weekSoFar[0].date,
          high: Math.max(...weekSoFar.map((c) => c.high)),
          low: Math.min(...weekSoFar.map((c) => c.low)),
        }
      : null,
    prevGreen: green ? { date: green.date, low: green.low } : null,
    prevRed: red ? { date: red.date, high: red.high } : null,
    allTimeHigh: athBefore || candle
      ? {
          value: newHigh ? candle.high : athBefore.high,
          date: newHigh ? now.date : athBefore.date,
          before: athBefore?.high ?? null, // the highest high before today
          since: past[0]?.date ?? null, // first candle Angel returned
        }
      : null,
    high52Week: yearHigh || candle
      ? { value: newYearHigh ? candle.high : yearHigh.high, date: newYearHigh ? now.date : yearHigh.date }
      : null,
    low52Week: yearLow || candle
      ? { value: newLow ? candle.low : yearLow.low, date: newLow ? now.date : yearLow.date }
      : null,
    ema: Object.fromEntries(EMA_PERIODS.map((period) => [period, liveEma(closes, period, now.ltp)])),
  };
}

function send(client, event, data) {
  client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function updateStatus() {
  const feed = feedStatus();
  let next;
  if (problem) next = problem;
  else if (feed.state === 'needs-login' || feed.state === 'error') next = { state: feed.state, message: feed.message };
  else if (!latest || feed.state === 'connecting') next = { state: 'connecting', message: '' };
  else next = { state: marketOpen() ? 'live' : 'closed', message: '' }; // live, or idle between watchers
  next = { ...next, ...sourceInfo() };
  if (JSON.stringify(next) === JSON.stringify(status)) return;
  status = next;
  for (const client of clients) send(client, 'status', status);
}

onSourceChange(() => {
  if (clients.size) updateStatus();
});

/** The high or low of the minute candles: the first candle to reach it, `better` telling which is further out. */
function extreme(candles, side, better) {
  const best = candles.reduce((top, candle) => (!top || better(candle[side], top[side]) ? candle : top), null);
  return { [side]: best?.[side] ?? null, [`${side}At`]: best?.time ?? null };
}

/** NIFTY 50's 1-minute candles on `date` from Upstox, or from Angel One when Upstox can't give them. */
async function loadMinute(date) {
  let candles = null;
  if (upstoxConfigured()) {
    try {
      candles = await upstoxMinuteCandles(NIFTY_INDEX_KEY, date);
    } catch (err) {
      console.error(`NIFTY 50 minute candles (Upstox): ${err.message}`);
    }
  }
  candles ??= await minuteCandles('NSE', NIFTY_TOKEN, date);
  // Whole minutes in the session (a candle's time is its start): 9:15 is the first, 3:39 the last
  const session = candles.filter((candle) => inSession(candle.time) && inSession(candle.time + 60_000));
  return {
    date,
    ...extreme(session, 'high', (a, b) => a > b),
    ...extreme(session, 'low', (a, b) => a < b),
  };
}

/**
 * `seen` after the tick `next` ({ date, time, ltp }): a new high or low when its LTP is one and its time is in the
 * session. A tick outside the session (the pre-open, or after 3:40 PM) changes nothing.
 */
export function noteSession(seen, { date, time, ltp }) {
  if (!(ltp > 0) || !inSession(time)) return seen;
  if (seen?.date !== date) return { date, high: ltp, highAt: time, low: ltp, lowAt: time };
  return {
    ...seen,
    ...(ltp > seen.high && { high: ltp, highAt: time }),
    ...(ltp < seen.low && { low: ltp, lowAt: time }),
  };
}

/**
 * Today's session high and low and when each was made (ms), { high, highAt, low, lowAt }, from `day` (today as the
 * feed gives it), `ticks` (seen) and `candles` (minute), the last two for day.date only. The higher high and the
 * lower low win; when the ticks and the candles are level, the earlier time does (a candle's time is the start of
 * its minute). Until the candles are in, the feed's high and low stand in, with the time of a tick in the session
 * that reached them. The values are null while the session has none (before 9:15 AM).
 */
export function sessionExtremes(day, ticks, candles) {
  ticks = ticks?.date === day.date ? ticks : null;
  candles = candles?.date === day.date ? candles : null;
  if (!candles) {
    return {
      high: day.high,
      highAt: ticks && ticks.high >= day.high ? ticks.highAt : null,
      low: day.low,
      lowAt: ticks && ticks.low <= day.low ? ticks.lowAt : null,
    };
  }
  const pick = (side, further) => {
    const at = `${side}At`;
    const best = [candles, ticks]
      .filter((source) => source?.[side] != null)
      .reduce(
        (top, source) =>
          !top || further(source[side], top[side]) || (source[side] === top[side] && source[at] < top[at])
            ? source
            : top,
        null,
      );
    return { [side]: best?.[side] ?? null, [at]: best?.[at] ?? null };
  };
  return { ...pick('high', (a, b) => a > b), ...pick('low', (a, b) => a < b) };
}

/**
 * Loads the day's minute candles when there are none for it yet, and again (at most once a minute) when the feed's
 * high or low has gone past the session's and moved since the candles were asked for: one the ticks missed, e.g.
 * while the feed was down. A feed high or low that hasn't moved since is the pre-open's, which doesn't count.
 */
function refreshMinute(day, session) {
  const feed = minute?.date === day.date ? minute.feed : null;
  const missed = (side, further) =>
    day[side] > 0 && day[side] !== feed[side] && (session[side] === null || further(day[side], session[side]));
  const stale = !feed || missed('high', (a, b) => a > b) || missed('low', (a, b) => a < b);
  if (!stale || minuteLoading || Date.now() - minuteFetchedAt < MINUTE_RETRY_MS) return;
  minuteLoading = true;
  minuteFetchedAt = Date.now();
  const asked = { high: day.high, low: day.low };
  loadMinute(day.date)
    .then((next) => {
      minute = { ...next, feed: asked };
      pushTimer ??= setTimeout(push, PUSH_MS);
    })
    .catch((err) => console.error(`NIFTY 50 minute candles: ${err.message}`))
    .finally(() => {
      minuteLoading = false;
    });
}

function push() {
  pushTimer = null;
  if (!history || !today) return;
  const session = sessionExtremes(today, seen, minute);
  refreshMinute(today, session);
  latest = {
    symbol: 'NIFTY 50',
    updatedAt: new Date(today.time).toISOString(),
    ...analyseDaily(history.candles, { ...today, ...session }),
  };
  for (const client of clients) send(client, 'daily', latest);
  updateStatus();
  // A new day: yesterday's candle is now history
  if (history.loadedOn !== istDate() && !starting && !retryTimer) start();
}

function setToday(next) {
  // A REST quote can be older than a tick that arrived while it was on its way
  if (today && next.time < today.time) return;
  today = next;
  seen = noteSession(seen, next);
  pushTimer ??= setTimeout(push, PUSH_MS);
  for (const listener of ltpListeners) listener(next.ltp);
}

function onTick(tick) {
  if (tick.kind !== 'index' || !(tick.ltp > 0)) return;
  const time = tick.time > 0 ? tick.time : Date.now();
  setToday({ date: istDate(time), time, ltp: tick.ltp, open: tick.open, high: tick.high, low: tick.low });
}

/** Daily candles, oldest first, going back `chunkDays` per request until the source has no more. */
async function loadCandles(fetchRange, chunkDays) {
  const candles = [];
  let to = Date.now();
  const oldest = to - HISTORY_YEARS * 365 * 86_400_000;
  for (let chunk = 0; to > oldest; chunk += 1) {
    const from = to - chunkDays * 86_400_000;
    if (chunk) await sleep(CANDLE_GAP_MS);
    let rows;
    try {
      rows = await fetchRange(istDate(from), istDate(to));
    } catch (err) {
      if (!chunk) throw err;
      break; // the older years only matter for the all-time high
    }
    if (!rows.length) break;
    candles.unshift(...rows);
    to = from - 86_400_000;
  }
  const byDate = new Map(candles.map((candle) => [candle.date, candle]));
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** NIFTY 50 daily candles from Upstox, or from Angel One when Upstox can't give them. */
async function loadHistory() {
  let upstoxError = null;
  if (upstoxConfigured()) {
    try {
      return await loadCandles((from, to) => upstoxDailyCandles(NIFTY_INDEX_KEY, from, to), UPSTOX_CHUNK_DAYS);
    } catch (err) {
      upstoxError = err;
    }
  }
  try {
    return await loadCandles((from, to) => dailyCandles('NSE', NIFTY_TOKEN, from, to), ANGEL_CHUNK_DAYS);
  } catch (err) {
    // Keep Angel's error code, so a needed login still shows the login form
    if (upstoxError) err.message = `Upstox: ${upstoxError.message} ${err.message}`;
    throw err;
  }
}

async function startNow() {
  clearTimeout(retryTimer);
  retryTimer = null;
  try {
    if (history?.loadedOn !== istDate()) history = { candles: await loadHistory(), loadedOn: istDate() };
    if (!clients.size) return;
    problem = null;
    watch('daily', { index: true, onTick });
    if (sourceInfo().source === 'angel') {
      try {
        const quote = await nseQuote(NIFTY_TOKEN);
        if (quote) setToday(quote);
      } catch (err) {
        // Ticks fill in today's candle; the fallback's snapshot does when Angel can't
        console.error(`NIFTY 50 quote: ${err.message}`);
      }
    }
  } catch (err) {
    problem = {
      state: err.code === 'NEEDS_LOGIN' ? 'needs-login' : 'error',
      message: err.message || 'Could not load the NIFTY 50 candles.',
    };
    // After a login, refreshDaily() starts again
    if (err.code !== 'NEEDS_LOGIN' && clients.size) {
      problem.message += ` Retrying in ${RETRY_MS / 1000}s.`;
      retryTimer = setTimeout(start, RETRY_MS);
    }
  }
  updateStatus();
}

function start() {
  starting ??= startNow().finally(() => {
    starting = null;
  });
  return starting;
}

/** Start again now, e.g. after a login. */
export function refreshDaily() {
  problem = null;
  if (clients.size) start();
}

/** GET /api/daily/stream */
export function streamDaily(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  const client = { res };
  clients.add(client);
  send(client, 'status', status);
  if (latest) send(client, 'daily', latest);
  // Comments keep idle connections (and the dev proxy) open
  const heartbeat = setInterval(() => res.write(':\n\n'), HEARTBEAT_MS);
  statusTimer ??= setInterval(updateStatus, STATUS_CHECK_MS);
  if (clients.size === 1) start();

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
    if (clients.size) return;
    watch('daily', null);
    clearInterval(statusTimer);
    clearTimeout(retryTimer);
    statusTimer = null;
    retryTimer = null;
  });
}
