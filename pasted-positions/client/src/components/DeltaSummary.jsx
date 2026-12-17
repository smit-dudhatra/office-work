import { useState } from 'react';
import { formatCell, roundTo, signClass } from '../lib/columns.js';
import { OTM_EXPIRY_VALUE, expiryLabel } from '../lib/positions.js';
import { breakevenText, joinAnd, zoneText } from '../lib/simulator.js';
import { formatLakhs, formatOi } from '../lib/topOi.js';

const TWO_DECIMALS = { type: 'number', decimals: 2 };
const PERCENT = { type: 'number', decimals: 2, percent: true };

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** The hover text of the margin figure: where it came from and how it adds up. */
function marginTitle({ margin, error }) {
  if (!margin) return error || undefined;
  const money = (value) => formatCell(value, TWO_DECIMALS);
  if (!margin.source) return `No margin needed: every position is offset by another · ${timeLabel(margin.at)}`;
  const from = margin.source === 'angel' ? 'Angel One' : 'Upstox';
  const lines = [
    `NRML, from ${from} · ${timeLabel(margin.at)}`,
    `Without margin benefit: ${money(margin.required)}`,
    `Margin benefit (hedges): ${money(margin.benefit)}`,
  ];
  if (margin.span !== null) lines.push(`SPAN: ${money(margin.span)}`);
  if (margin.exposure !== null) lines.push(`Exposure: ${money(margin.exposure)}`);
  if (margin.premium !== null) lines.push(`Option premium (buys): ${money(margin.premium)}`);
  for (const { source, reason } of margin.skipped) lines.push(`${source} not used: ${reason}`);
  return lines.join('\n');
}

/** The hover text of the expiry P&L: what "expires here" means. */
function expiryTitle(net) {
  if (net.spot === null) return 'Waiting for the NIFTY 50 LTP.';
  const settles = net.expiries > 1 ? `the ${expiryLabel(net.nearestExpiry)} options` : 'every option';
  const later = net.expiries > 1 ? '\nLater expiries are at their live LTP, since they would still be trading.' : '';
  return (
    `If NIFTY 50 expired at ${formatCell(net.spot, TWO_DECIMALS)} (its LTP now), ${settles} would be worth what they ` +
    `are in the money (CE: NIFTY − strike, PE: strike − NIFTY), or ₹${OTM_EXPIRY_VALUE.toFixed(2)} out of the money.` +
    later +
    (net.withBooked ? `\n${BOOKED_NOTE}` : '')
  );
}

const BOOKED_NOTE =
  'Includes the booked P&L of the box under the header (the Total sheet’s, or the amount typed there by hand).';

/** "+ booked" after a figure's name when the booked P&L is added to it. */
function BookedTag({ net }) {
  return net.withBooked ? (
    <span className="booked-tag" title={BOOKED_NOTE}>
      + booked
    </span>
  ) : null;
}

/** The hover text of the breakeven: where it's a profit and where a loss, and what the percentages are. */
function breakevenTitle(net, text) {
  const { breakeven } = net;
  const at = `At expiry${net.expiries > 1 ? ` (${expiryLabel(net.nearestExpiry)})` : ''}`;
  if (!breakeven.points.length) return `${at}, ${text.none}.`;
  const lines = [
    `Where the expiry P&L turns between profit and loss (exact, not rounded to 50)`,
    `${at}: profit ${joinAnd(breakeven.profit.map(zoneText))}; loss ${joinAnd(breakeven.loss.map(zoneText))}`,
  ];
  if (net.spot === null) lines.push('Waiting for the NIFTY 50 LTP for the percentages.');
  else {
    lines.push(`%: distance of each breakeven from the NIFTY 50 LTP (${formatCell(net.spot, TWO_DECIMALS)})`);
    if (text.width) lines.push(`Range: (upper − lower breakeven) ÷ LTP`);
  }
  return lines.join('\n');
}

/**
 * The highest expiry P&L on one side of the NIFTY LTP (`side` 'below' / 'above'), from net.aroundLtp: the amount,
 * and under it the NIFTY close(s) it's made at with their distance from the LTP. '…' while the LTP is unknown, '—'
 * when the simulator's table has no close on that side, or when `off` (no breakeven: no entry prices).
 */
function SideMax({ side, net, off }) {
  if (off) {
    return (
      <div>
        <dt>Max profit {side} LTP</dt>
        <dd>—</dd>
      </div>
    );
  }
  const mark = net.aroundLtp?.[side] ?? null;
  const ltp = net.spot === null ? '' : ` (${formatCell(net.spot, TWO_DECIMALS)})`;
  const title = [
    `The highest expiry P&L at the NIFTY 50 closes ${side} the LTP${ltp}, every 50 points, as in the P&L simulator. ` +
      'Every close that makes it is listed, so a flat zone shows whole; ≤ / ≥ means it stays the same past the end of ' +
      'the simulator’s range.',
    'Distance: level − LTP, negative below the LTP and positive above it; % = distance ÷ LTP',
  ].join('\n');
  return (
    <div>
      <dt>
        {mark?.label ?? 'Max profit'} {side} LTP
        {net.expiries > 1 && ` (${expiryLabel(net.nearestExpiry)})`}
        <BookedTag net={net} />
      </dt>
      <dd className={['has-tip', mark && signClass(roundTo(mark.value, 2))].filter(Boolean).join(' ')} title={title}>
        {mark ? formatCell(mark.value, TWO_DECIMALS) : net.aroundLtp ? '—' : '…'}
        {mark && (
          <span className="delta-sub">
            @ {mark.at} · {mark.distances}
          </span>
        )}
      </dd>
    </div>
  );
}

const STRIKE = { type: 'number', decimals: 0 };
/** "+695.00", "-120.50": a figure with its sign. */
const signedFigure = (value) => `${roundTo(value, 2) > 0 ? '+' : ''}${formatCell(value, TWO_DECIMALS)}`;

/** The hover text of the first CE / PE: which option it is and how the distance is measured. */
function firstTitle(type, net) {
  if (!net.sells) return 'No SELL positions.';
  if (!net.first) return 'Waiting for the NIFTY 50 LTP.';
  return [
    `The ${type === 'CE' ? 'lowest' : 'highest'} SELL ${type} strike (flips included) in the ` +
      `${expiryLabel(net.first.expiry)} expiry: the first one NIFTY 50 reaches going ${type === 'CE' ? 'up' : 'down'}. ` +
      'It stays on that strike once NIFTY crosses it, and shows ITM.',
    `NIFTY 50 LTP: ${formatCell(net.spot, TWO_DECIMALS)}`,
    'Distance: strike − LTP, negative below the LTP and positive above it; % = distance ÷ LTP',
    `OTM / ITM: out of or in the money (a ${type} is out of it ${type === 'CE' ? 'above' : 'below'} the LTP), ` +
      'green out of it and red in it',
    'The price after @ is the option’s LTP.',
  ].join('\n');
}

/** Green out of the money (safe for a seller), red in it, plain at the money. */
const MONEYNESS_CLASS = { OTM: 'pos', ITM: 'neg', ATM: '' };

/**
 * First CE / PE: the lowest sold CE / highest sold PE strike, with its distance from the NIFTY LTP in points and as a % of it
 * (negative below, positive above), OTM / ITM (green / red), and the option's LTP. The same as the JPEG's
 * First CE At / First PE At.
 */
function FirstLeg({ type, net }) {
  const leg = net.first?.[type] ?? null;
  let value = net.sells ? '…' : '—'; // waiting for the NIFTY LTP, or nothing sold
  let sub = null;
  if (net.first && !leg) {
    value = '—';
    sub = `no SELL ${type}`;
  } else if (leg) {
    value = `${formatCell(leg.strike, STRIKE)} ${type}`;
    sub = (
      <>
        <span className={MONEYNESS_CLASS[leg.moneyness] || undefined}>
          {signedFigure(leg.distance)} ({signedFigure(leg.percent)}%) {leg.moneyness}
        </span>
        {leg.ltp !== null && ` @ ${formatCell(leg.ltp, TWO_DECIMALS)}`}
      </>
    );
  }
  return (
    <div>
      <dt>
        First {type}
        {net.expiries > 1 && net.first && ` (${expiryLabel(net.first.expiry)})`}
      </dt>
      <dd className="has-tip" title={firstTitle(type, net)}>
        {value}
        {sub && <span className="delta-sub">{sub}</span>}
      </dd>
    </div>
  );
}

const DISTANCE_KEY = 'show-buy-sell-distance';

function readShowDistance() {
  try {
    return localStorage.getItem(DISTANCE_KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * Whether the CE / PE distance shows, in the header and the JPEG: on at first, then remembered in this browser.
 * Returns [show, setShow].
 */
export function useShowDistance() {
  const [show, setShow] = useState(readShowDistance);
  function choose(next) {
    setShow(next);
    try {
      localStorage.setItem(DISTANCE_KEY, String(next));
    } catch {
      // Not remembered; the box still works
    }
  }
  return [show, choose];
}

/** The hover text of the CE / PE distance: which strikes it's between and which way round. */
function distanceTitle(type, gap) {
  const expiry = gap ? `the ${expiryLabel(gap.expiry)} expiry (the First CE / PE's)` : 'the nearest expiry with a SELL';
  const [buy, sell] = type === 'CE' ? ['lowest BUY CE', 'lowest SELL CE'] : ['highest BUY PE', 'highest SELL PE'];
  return [
    `${type} distance = ${type === 'CE' ? `${sell} − ${buy}` : `${buy} − ${sell}`} strike, in ${expiry}, flips included.`,
    `Negative when the BUY is further out than the SELL (${type === 'CE' ? 'above' : 'below'} it).`,
    'It does not depend on the NIFTY LTP.',
  ].join('\n');
}

/** One line of the CE / PE distance tile: the figure, then the BUY and SELL strikes it's between, or what's missing. */
function DistanceLine({ type, gap }) {
  const side = gap?.[type] ?? null;
  let value = '—';
  let sub = `no SELL ${type}`;
  if (side?.sell !== null && side?.sell !== undefined) {
    if (side.buy === null) sub = `no BUY ${type} · sell ${formatCell(side.sell, STRIKE)}`;
    else {
      value = formatCell(side.distance, STRIKE);
      sub = `buy ${formatCell(side.buy, STRIKE)} → sell ${formatCell(side.sell, STRIKE)}`;
    }
  }
  return (
    <div>
      <dt>{type} distance</dt>
      <dd className="has-tip" title={distanceTitle(type, gap)}>
        {value}
        <span className="delta-sub">{sub}</span>
      </dd>
    </div>
  );
}

/**
 * CE / PE distance: the gap between the first BUY and the first SELL strike each way (net.distance, from
 * buySellDistance), under a box that shows or hides it, here and in the JPEG. `show` / `onShow` are the box.
 */
function BuySellDistance({ net, show, onShow }) {
  const gap = net.distance;
  return (
    <div className="distance-tile">
      <dt>
        <label className="booked-check distance-check">
          <input type="checkbox" checked={show} onChange={(event) => onShow(event.target.checked)} />
          CE / PE distance
          {net.expiries > 1 && gap && ` (${expiryLabel(gap.expiry)})`}
        </label>
      </dt>
      <dd>
        {show ? (
          <dl className="distance-list">
            {['CE', 'PE'].map((type) => (
              <DistanceLine key={type} type={type} gap={gap} />
            ))}
          </dl>
        ) : (
          <span className="delta-sub">tick to show it here and in the JPEG</span>
        )}
      </dd>
    </div>
  );
}

/**
 * Max CE / PE OI: the strike with the most open interest of that side, rank 1 of the Top 3 OI card, with its OI in
 * lakhs. `oi` is the card's latest update (null until there is one). The expiry is named when it isn't the
 * positions' nearest one.
 */
function MaxOi({ type, oi, nearestExpiry }) {
  const top = oi?.[type][0] ?? null;
  const title = oi
    ? [
        `The ${type} strike with the most open interest of the ${expiryLabel(oi.expiry)} expiry, among ` +
          `${formatCell(oi.atm, STRIKE)} (the strike nearest the NIFTY LTP) and ${oi.eachSide} strikes either side ` +
          `(${formatCell(oi.from, STRIKE)} – ${formatCell(oi.to, STRIKE)}): rank 1 of the Top 3 OI card.`,
        top ? `OI: ${formatOi(top.oi)} (${formatLakhs(top.oi)}; 1 L = 1,00,000)` : `No ${type} OI yet.`,
      ].join('\n')
    : 'Waiting for the open interest of the NIFTY strikes.';
  return (
    <div>
      <dt>
        Max {type} OI
        {oi && oi.expiry !== nearestExpiry && ` (${expiryLabel(oi.expiry)})`}
      </dt>
      <dd className="has-tip" title={title}>
        {top ? `${formatCell(top.strike, STRIKE)} · ${formatLakhs(top.oi)}` : '…'}
      </dd>
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89M13.5 2.5v3.6H9.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function statusText({ status, message, source }, updatedAt) {
  const at = updatedAt ? ` · updated ${timeLabel(updatedAt)}` : '';
  const from = source === 'angel' ? 'Angel One (fallback)' : 'Upstox';
  switch (status) {
    case 'live':
      return `Live from ${from}${at}`;
    case 'closed':
      return `Market closed · last greeks from ${from}${at}`;
    case 'connecting':
      return 'Connecting to Angel One…';
    case 'needs-login':
      return 'Waiting for Angel One login';
    default:
      return message;
  }
}

/**
 * Live P&L, margin and net delta of the pasted positions, with the live-data status.
 * `net` is { qty, lots, pnl, hasPrices, missing, missingPnl, buys, sells, breakeven, … } over all rows; qty / lots /
 * pnl are null until greeks and prices arrive, and breakeven (from simulate()) is null without an entry price. Delta follows the greeks poll; LTP and P&L tick with the live feed.
 * `withBooked` says the Total sheet's booked P&L is added to the expiry P&L, the breakeven and the max profit below /
 * above the LTP; each then has a "+ booked" tag.
 * `margin` comes from useMargin. `topOi` is the latest top open interest update (null until there is one).
 * `showDistance` / `onShowDistance` are the box of the CE / PE distance (from useShowDistance).
 */
export default function DeltaSummary({ net, live, updatedAt, margin, topOi = null, showDistance, onShowDistance }) {
  const figure = (value) => (value === null ? '—' : formatCell(value, TWO_DECIMALS));
  const loading = margin.status === 'loading' || margin.status === 'idle';
  const stale = loading || margin.status === 'waiting';
  const final = margin.margin?.final ?? null;
  // The last margin stays on screen, dimmed, while the next one loads or the server can't be reached
  const marginClass = final === null ? undefined : stale ? 'has-tip is-stale' : 'has-tip';
  const pnl = net.hasPrices ? net.pnl : null;
  const returnOnMargin = pnl !== null && final > 0 ? (pnl / final) * 100 : null;
  const breakeven = net.hasPrices && net.breakeven ? breakevenText(net.breakeven, net.spot) : null;
  // Three fixed rows of five, every tile always in its place ('—' when it has nothing to show):
  // P&L and payoff / first strikes, top OI and CE / PE distance / margin, delta and positions
  return (
    <section className="delta-summary" aria-label="Position P&L, margin and delta">
      <dl className="delta-figures delta-grid">
        <div>
          <dt>Live P&amp;L</dt>
          <dd className={pnl === null ? undefined : signClass(roundTo(pnl, 2))}>{figure(pnl)}</dd>
        </div>
        {net.hasPrices ? (
          <div>
            <dt>
              Expiry P&amp;L
              {net.expiries > 1 && ` (${expiryLabel(net.nearestExpiry)})`}
              {net.spot !== null && ` @ ${formatCell(net.spot, TWO_DECIMALS)}`}
              <BookedTag net={net} />
            </dt>
            <dd
              className={['has-tip', net.expiryPnl !== null && signClass(roundTo(net.expiryPnl, 2))].filter(Boolean).join(' ')}
              title={expiryTitle(net)}
            >
              {net.spot === null ? '…' : figure(net.expiryPnl)}
            </dd>
          </div>
        ) : (
          <div>
            <dt>Expiry P&amp;L</dt>
            <dd>—</dd>
          </div>
        )}
        {breakeven ? (
          <div>
            <dt>
              Breakeven
              {net.expiries > 1 && ` (${expiryLabel(net.nearestExpiry)})`}
              <BookedTag net={net} />
            </dt>
            <dd className="has-tip" title={breakevenTitle(net, breakeven)}>
              {breakeven.value}
              <span className="delta-sub">
                {breakeven.none ||
                  [breakeven.percents, breakeven.width && `range ${breakeven.width}`].filter(Boolean).join(' · ') ||
                  '…'}
              </span>
            </dd>
          </div>
        ) : (
          <div>
            <dt>Breakeven</dt>
            <dd>—</dd>
          </div>
        )}
        {['below', 'above'].map((side) => (
          <SideMax key={side} side={side} net={net} off={!breakeven} />
        ))}
        {['CE', 'PE'].map((type) => (
          <FirstLeg key={type} type={type} net={net} />
        ))}
        {['CE', 'PE'].map((type) => (
          <MaxOi key={`oi-${type}`} type={type} oi={topOi} nearestExpiry={net.nearestExpiry} />
        ))}
        <BuySellDistance net={net} show={showDistance} onShow={onShowDistance} />
        <div className="delta-row-start">
          <dt className="margin-label">
            Margin (NRML)
            <button
              type="button"
              className="refresh-btn"
              onClick={margin.refresh}
              disabled={loading}
              aria-label="Recalculate the margin"
              title="Recalculate the margin"
            >
              <RefreshIcon />
            </button>
          </dt>
          <dd className={marginClass} title={marginTitle(margin)}>
            {final !== null ? figure(final) : stale ? '…' : '—'}
          </dd>
        </div>
        <div>
          <dt>Return on margin</dt>
          <dd className={returnOnMargin === null ? undefined : signClass(roundTo(returnOnMargin, 2))}>
            {returnOnMargin === null ? '—' : formatCell(returnOnMargin, PERCENT)}
          </dd>
        </div>
        <div>
          <dt>Net delta (qty)</dt>
          <dd>{figure(net.qty)}</dd>
        </div>
        <div>
          <dt>Net delta (lots)</dt>
          <dd>{figure(net.lots)}</dd>
        </div>
        <div>
          <dt>Positions</dt>
          <dd>
            {net.buys} BUY · {net.sells} SELL
          </dd>
        </div>
      </dl>
      <div className="delta-status" role="status">
        <span className={`status-dot is-${live.status}`} aria-hidden="true" />
        <span>{statusText(live, updatedAt)}</span>
      </div>
      {net.missing > 0 && (
        <p className="delta-note">
          {net.missing} row{net.missing === 1 ? ' has' : 's have'} no greeks from Angel One (strike or expiry not
          listed), so {net.missing === 1 ? 'it is' : 'they are'} left out of the net delta.
        </p>
      )}
      {!net.hasPrices && (
        <p className="delta-note">
          No Buy Price and Sell Price columns were found, so the live LTP and P&amp;L are off.
        </p>
      )}
      {net.missingPnl > 0 && (
        <p className="delta-note">
          {net.missingPnl} row{net.missingPnl === 1 ? ' has' : 's have'} no live P&amp;L (no price from Angel One, or
          no entry price in the sheet), so {net.missingPnl === 1 ? 'it is' : 'they are'} left out of the total.
        </p>
      )}
      {net.hasPrices && net.missingExpiry > 0 && (
        <p className="delta-note">
          {net.missingExpiry} row{net.missingExpiry === 1 ? ' has' : 's have'} no expiry P&amp;L (no entry price in the
          sheet{net.expiries > 1 ? ', or no live price for a later expiry' : ''}), so{' '}
          {net.missingExpiry === 1 ? 'it is' : 'they are'} left out of it.
        </p>
      )}
      {margin.status === 'error' && <p className="delta-note">Margin: {margin.error}</p>}
      {margin.status === 'waiting' && (
        <p className="delta-note">Margin: {margin.error} Trying again every few seconds.</p>
      )}
      {margin.margin?.missing > 0 && (
        <p className="delta-note">
          {margin.margin.missing} row{margin.margin.missing === 1 ? ' is' : 's are'} not in Angel One&rsquo;s
          instrument list (expired, or strike not listed), so {margin.margin.missing === 1 ? 'it is' : 'they are'} left
          out of the margin.
        </p>
      )}
      {net.hasPrices && live.feed.state === 'error' && (
        <p className="delta-note">Live prices: {live.feed.message} The last prices are shown.</p>
      )}
    </section>
  );
}
