import { nfoOpenInterest } from './angel.js';
import { niftyLtp, onNiftyLtp } from './daily.js';
import { feedStatus, onSourceChange, sourceInfo, watch } from './feed.js';
import { EXPIRY_RE, niftyChain, niftyNearestChain } from './instruments.js';
import { marketOpen } from './market.js';

// The NIFTY option strikes with the most open interest, for the browser, ranked as angel_nifty_oi.py ranks them:
// an expiry's strike nearest the NIFTY 50 LTP (ATM) and STRIKES_EACH_SIDE listed strikes either side of it, CE and
// PE, their OI live on the feed (see feed.js), and the TOP_COUNT strikes of each side with the most OI.
// The expiry is the nearest one, or the one a page asks for (?expiry=16DEC2026, when every position it shows has that
// expiry) while that one is still trading. Each expiry asked for is a stream of its own, shared by the pages asking.
// Upstox sends each option's OI when it subscribes; on the Angel One fallback one REST quote does.
// Server-sent events: `status` and `oi`.

export const STRIKES_EACH_SIDE = 10;
export const TOP_COUNT = 3;
const PUSH_MS = 250; // at most four updates a second
const CHECK_MS = 30_000; // the market opening or closing, the expiry ending at 3:40 PM, a new day's instrument list
const RETRY_MS = 30_000;
const HEARTBEAT_MS = 15_000;

const streams = new Map(); // expiry asked for ('' for the nearest) → its stream, while a page has it open

function send(client, event, data) {
  client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * The `count` options of one side ('CE' or 'PE') with the most OI, most first: [{ strike, oi }]. `rows` are the
 * strikes to rank ([{ strike }]), `values` strike → { CE?, PE? }. A strike with no OI for that side is left out;
 * ties go to the lower strike.
 */
export function topOpenInterest(rows, values, type, count = TOP_COUNT) {
  return rows
    .filter(({ strike }) => values.get(strike)?.[type] !== undefined)
    .map(({ strike }) => ({ strike, oi: values.get(strike)[type] }))
    .sort((a, b) => b.oi - a.oi || a.strike - b.strike)
    .slice(0, count);
}

/**
 * The OI of one expiry for the pages that want it: `wanted` ("16DEC2026") while it is still trading, else (or with
 * `wanted` '') the nearest expiry. Its `oi` updates carry `requested`, the expiry asked for (null for the nearest).
 */
function createStream(wanted) {
  const name = wanted ? `oi:${wanted}` : 'oi'; // its ticks on the feed
  const clients = new Set(); // { res }
  let status = { state: 'connecting', message: '', ...sourceInfo() };
  let problem = null; // { state, message } when the strikes couldn't be loaded
  let chain = null; // { expiry, strikes: [{ strike, CE, PE }] }: the expiry's strikes, lowest first
  let spot = null; // NIFTY 50 LTP
  let center = null; // index in chain.strikes of the window's ATM; null until NIFTY has a price
  let windowRows = []; // the strikes watched: ATM ± STRIKES_EACH_SIDE, lowest first
  let tokens = new Map(); // NSE token → [strike, 'CE' | 'PE'], of windowRows
  const oi = new Map(); // strike → { CE?, PE? }: the latest OI of each option watched
  let changedAt = null; // when an OI last changed (ms)
  let latest = null; // last `oi` payload
  let pushTimer = null;
  let checkTimer = null;
  let retryTimer = null;
  let loading = null;
  let seeding = false;

  function updateStatus() {
    const feed = feedStatus();
    let next;
    if (problem) next = problem;
    else if (feed.state === 'needs-login' || feed.state === 'error') next = { state: feed.state, message: feed.message };
    else if (!latest || feed.state === 'connecting') next = { state: 'connecting', message: '' };
    else next = { state: marketOpen() ? 'live' : 'closed', message: '' };
    next = { ...next, ...sourceInfo() };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const client of clients) send(client, 'status', status);
  }

  function push() {
    pushTimer = null;
    if (!chain || center === null || !windowRows.length) return;
    const known = (type) => windowRows.filter(({ strike }) => oi.get(strike)?.[type] !== undefined).length;
    latest = {
      expiry: chain.expiry,
      requested: wanted || null,
      atm: chain.strikes[center].strike,
      eachSide: STRIKES_EACH_SIDE,
      from: windowRows[0].strike,
      to: windowRows.at(-1).strike,
      strikes: windowRows.length,
      updatedAt: changedAt === null ? null : new Date(changedAt).toISOString(),
      known: { CE: known('CE'), PE: known('PE') },
      CE: topOpenInterest(windowRows, oi, 'CE'),
      PE: topOpenInterest(windowRows, oi, 'PE'),
    };
    for (const client of clients) send(client, 'oi', latest);
    updateStatus();
  }

  function schedulePush() {
    pushTimer ??= setTimeout(push, PUSH_MS);
  }

  function setOi([strike, type], value) {
    if (!oi.has(strike)) oi.set(strike, {});
    const values = oi.get(strike);
    if (values[type] === value) return;
    values[type] = value;
    changedAt = Date.now();
    schedulePush();
  }

  function onTick(tick) {
    if (tick.kind === 'index') {
      setSpot(tick.ltp);
      return;
    }
    const option = tokens.get(tick.token);
    if (option && tick.oi >= 0) setOi(option, tick.oi);
  }

  /** Watches the window's options (and NIFTY 50, which moves it), dropping the OI of strikes that left it. */
  function setWindow(rows) {
    windowRows = rows;
    tokens = new Map(rows.flatMap(({ strike, CE, PE }) => [[CE, [strike, 'CE']], [PE, [strike, 'PE']]]));
    const kept = new Set(rows.map(({ strike }) => strike));
    for (const strike of oi.keys()) if (!kept.has(strike)) oi.delete(strike);
    watch(name, { index: true, options: [...tokens.keys()], oi: true, onTick });
    schedulePush();
    seed();
  }

  /**
   * Centres the window on the strike nearest the LTP (halfway between two, the higher, as angel_nifty_oi.py picks).
   * Once centred, it moves only when the LTP is more than a strike from its centre, so NIFTY hovering halfway
   * between two strikes doesn't resubscribe on every tick.
   */
  function followSpot() {
    if (!chain || !(spot > 0) || !clients.size) return;
    const { strikes } = chain;
    if (center !== null) {
      const atm = strikes[center].strike;
      const neighbour = strikes[center + Math.sign(spot - atm)];
      if (!neighbour || Math.abs(spot - atm) <= Math.abs(neighbour.strike - atm)) return;
    }
    let nearest = 0;
    strikes.forEach(({ strike }, i) => {
      if (Math.abs(strike - spot) <= Math.abs(strikes[nearest].strike - spot)) nearest = i;
    });
    center = nearest;
    setWindow(strikes.slice(Math.max(0, center - STRIKES_EACH_SIDE), center + STRIKES_EACH_SIDE + 1));
  }

  function setSpot(ltp) {
    if (!(ltp > 0)) return;
    spot = ltp;
    followSpot();
  }

  /** On the Angel One fallback, the OI of options in the window that have none yet, from one REST quote. */
  async function seed() {
    if (seeding || sourceInfo().source !== 'angel') return;
    const missing = [...tokens].filter(([, [strike, type]]) => oi.get(strike)?.[type] === undefined);
    if (!missing.length) return;
    seeding = true;
    try {
      const values = await nfoOpenInterest(missing.map(([token]) => token));
      for (const [token, value] of values) {
        const option = tokens.get(token);
        // A tick that arrived meanwhile is newer than this quote
        if (option && oi.get(option[0])?.[option[1]] === undefined) setOi(option, value);
      }
    } catch (err) {
      if (err.code !== 'NEEDS_LOGIN') console.error(`NIFTY option OI: ${err.message}`);
    } finally {
      seeding = false;
    }
  }

  const sameChain = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /**
   * The expiry's strikes: the one asked for while it trades, else the nearest. Loaded again every CHECK_MS, so an
   * expiry ending (3:40 PM) or a new day's instrument list moves it on.
   */
  async function loadChainNow() {
    clearTimeout(retryTimer);
    retryTimer = null;
    try {
      const next = (wanted && (await niftyChain(wanted))) || (await niftyNearestChain());
      if (!clients.size) return;
      if (!next) throw new Error('Angel One lists no NIFTY option with both a CE and a PE.');
      problem = null;
      if (!sameChain(next, chain)) {
        if (next.expiry !== chain?.expiry) {
          oi.clear();
          changedAt = null;
        }
        chain = next;
        center = null;
      }
      followSpot();
      // No window until NIFTY has a price, but its ticks are wanted to place it
      if (center === null) watch(name, { index: true, options: [], oi: true, onTick });
    } catch (err) {
      problem = { state: 'error', message: `${err.message || 'Could not load the NIFTY strikes.'} Retrying in ${RETRY_MS / 1000}s.` };
      if (clients.size) retryTimer = setTimeout(loadChain, RETRY_MS);
    }
    updateStatus();
  }

  function loadChain() {
    loading ??= loadChainNow().finally(() => {
      loading = null;
    });
    return loading;
  }

  function check() {
    loadChain();
    seed();
    updateStatus();
  }

  /** The feed moved between Upstox and Angel One. */
  function sourceChanged() {
    if (!clients.size) return;
    updateStatus();
    seed(); // now on Angel One: its quote fills in what its ticks haven't sent yet
  }

  /** Start again now, e.g. after a login. */
  function refresh() {
    if (!clients.size) return;
    loadChain();
    seed();
  }

  function open(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    const client = { res };
    clients.add(client);
    send(client, 'status', status);
    if (latest) send(client, 'oi', latest);
    // Comments keep idle connections (and the dev proxy) open
    const heartbeat = setInterval(() => res.write(':\n\n'), HEARTBEAT_MS);
    checkTimer ??= setInterval(check, CHECK_MS);
    if (clients.size === 1) {
      spot = niftyLtp() ?? spot;
      loadChain();
    }

    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(client);
      if (clients.size) return;
      // Nothing is watched while no page is open, so nothing kept would stay current; the next page starts afresh
      watch(name, null);
      clearInterval(checkTimer);
      clearTimeout(retryTimer);
      clearTimeout(pushTimer);
      checkTimer = null;
      retryTimer = null;
      pushTimer = null;
      center = null;
      windowRows = [];
      tokens = new Map();
      oi.clear();
      if (streams.get(wanted) === stream) streams.delete(wanted);
    });
  }

  const stream = { open, setSpot, sourceChanged, refresh };
  return stream;
}

// The daily analysis may have NIFTY's price first (on Angel One it asks for a quote, where ticks may not come yet)
onNiftyLtp((ltp) => {
  for (const stream of streams.values()) stream.setSpot(ltp);
});

onSourceChange(() => {
  for (const stream of streams.values()) stream.sourceChanged();
});

/** Start again now, e.g. after a login. */
export function refreshOi() {
  for (const stream of streams.values()) stream.refresh();
}

/** GET /api/oi/stream, or /api/oi/stream?expiry=16DEC2026 for that expiry while it trades (else the nearest). */
export function streamOi(req, res) {
  const asked = String(req.query.expiry ?? '').toUpperCase();
  const wanted = EXPIRY_RE.test(asked) ? asked : '';
  if (!streams.has(wanted)) streams.set(wanted, createStream(wanted));
  streams.get(wanted).open(req, res);
}
