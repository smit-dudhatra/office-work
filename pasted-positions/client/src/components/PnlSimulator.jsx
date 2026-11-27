import { Fragment, useRef } from 'react';
import { formatCell, signClass } from '../lib/columns.js';
import { OTM_EXPIRY_VALUE, expiryLabel } from '../lib/positions.js';
import {
  SIMULATOR_EDGE,
  SIMULATOR_STEP,
  breakevenText,
  joinAnd,
  levelText,
  percentFrom,
  zoneText,
} from '../lib/simulator.js';

const TWO_DECIMALS = { type: 'number', decimals: 2 };
const EDGE_PERCENT = `${SIMULATOR_EDGE * 100}%`;
/** NIFTY close, P&L and the close's distance from the LTP; the dividers span them all. */
const COLUMNS = 3;

const money = (value) => formatCell(value, TWO_DECIMALS);

/**
 * Closes as runs of neighbours: "24,800 – 25,700", or "24,350 and 26,000 – 26,200". A run that reaches the end of
 * the table, where the P&L stays the same past it, is open-ended: "≥ 26,000", "≤ 24,550".
 */
function closesLabel(closes, { rows, flatBelow, flatAbove }) {
  const runs = [];
  for (const close of closes) {
    const run = runs[runs.length - 1];
    if (run && close - run[1] === SIMULATOR_STEP) run[1] = close;
    else runs.push([close, close]);
  }
  const [first, last] = [rows[0].close, rows[rows.length - 1].close];
  return joinAnd(
    runs.map(([from, to]) => {
      if (from === first && flatBelow) return `≤ ${levelText(to)}`;
      if (to === last && flatAbove) return `≥ ${levelText(from)}`;
      return from === to ? levelText(from) : `${levelText(from)} – ${levelText(to)}`;
    }),
  );
}

/**
 * The highest and lowest P&L with every close that makes it, or [] when there is nothing to mark (no P&L, or the
 * same at every close). Named for what they are: a lowest P&L that is still a profit isn't a loss.
 */
function extremes({ rows, best, worst }) {
  if (best === null || best === worst) return [];
  const at = (pnl) => rows.filter((row) => row.pnl === pnl).map((row) => row.close);
  return [
    { key: 'best', label: best > 0 ? 'Max profit' : 'Least loss', value: best, closes: at(best) },
    { key: 'worst', label: worst < 0 ? 'Max loss' : 'Least profit', value: worst, closes: at(worst) },
  ];
}

/** A breakeven level with its distance from the LTP: "24,749 (-1.02%)". */
function levelFrom(point, ltp) {
  return `${levelText(point)}${ltp === null ? '' : ` (${percentFrom(point, ltp)})`}`;
}

/** The breakeven line of the notes: the levels, the range, and where it's a profit and where a loss. */
function BreakevenFact({ breakeven, ltp }) {
  const text = breakevenText(breakeven, ltp);
  const { points } = breakeven;
  return (
    <li>
      <span className="sim-swatch is-breakeven" aria-hidden="true" />
      {points.length ? (
        <>
          Breakeven{points.length > 1 ? 's' : ''}{' '}
          {points.map((point, i) => (
            <Fragment key={point}>
              {i > 0 && (i === points.length - 1 ? ' and ' : ', ')}
              <strong>{levelFrom(point, ltp)}</strong>
            </Fragment>
          ))}
          {text.width && `, a range of ${text.width} of the LTP`}: profit {joinAnd(breakeven.profit.map(zoneText))};
          loss {joinAnd(breakeven.loss.map(zoneText))}
        </>
      ) : (
        `No breakeven: ${text.none}`
      )}
    </li>
  );
}

/**
 * The P&L if NIFTY closes the nearest expiry at each price from 1% below the lowest strike to 1% above the highest,
 * every 50 points, closed until the user opens it. The close(s) with the highest P&L are green and the lowest red,
 * ties included, and a divider marks each breakeven. A badge marks the NIFTY LTP between the closes either side of
 * it, pinned to the table's top or bottom edge while that spot is scrolled out of view, and the table scrolls to it
 * on open. `simulation` is what simulate() returns, with `nearestExpiry` and `expiries` (how many there are); `ltp` is
 * the NIFTY LTP (null while unknown), for the badge and the breakevens' distance.
 */
export default function PnlSimulator({ simulation, ltp }) {
  const { low, high, rows, best, worst, missing, nearestExpiry, expiries, breakeven } = simulation;
  const marks = extremes(simulation);
  const scrollRef = useRef(null);
  const ltpRef = useRef(null);
  const settling =
    expiries > 1
      ? `the ${expiryLabel(nearestExpiry)} options settle at what they are`
      : 'every option settles at what it is';
  const rowClass = (pnl) => {
    if (!marks.length) return undefined;
    return pnl === best ? 'is-best' : pnl === worst ? 'is-worst' : undefined;
  };
  // The breakevens and the LTP, in rising order
  const markers = [
    ...(breakeven?.points ?? []).map((value) => ({ kind: 'breakeven', value })),
    ...(ltp === null ? [] : [{ kind: 'ltp', value: ltp }]),
  ].sort((a, b) => a.value - b.value);
  // Markers above `above` and up to `upTo`, as dividers between the rows (above the first row or below the last when
  // they're outside the table's range)
  const dividers = (above, upTo) =>
    markers
      .filter(({ value }) => value > above && value <= upTo)
      .map(({ kind, value }) =>
        kind === 'ltp' ? (
          <tr key="ltp" ref={ltpRef} className="sim-ltp">
            <td colSpan={COLUMNS}>
              <span className="sim-ltp-badge">LTP: {money(value)}</span>
            </td>
          </tr>
        ) : (
          <tr key={`breakeven-${value}`} className="sim-breakeven">
            <td colSpan={COLUMNS}>Breakeven {levelFrom(value, ltp)}</td>
          </tr>
        ),
      );
  const beText = breakeven ? breakevenText(breakeven, ltp) : null;

  // On open: pin the LTP badge just under the header (its height is only known once open), and scroll the table to
  // centre the LTP. A pinned badge is drawn at the edge, not where it sits, so the row next to it gives the spot.
  const onToggle = (event) => {
    const scroll = scrollRef.current;
    if (!event.currentTarget.open || !scroll) return;
    const head = scroll.querySelector('thead').offsetHeight;
    scroll.style.setProperty('--sim-head', `${head}px`);
    const badge = ltpRef.current;
    if (!badge) return;
    const spot = badge.nextElementSibling
      ? badge.nextElementSibling.getBoundingClientRect().top
      : badge.previousElementSibling.getBoundingClientRect().bottom;
    scroll.scrollTop += spot - scroll.getBoundingClientRect().top - (scroll.clientHeight + head) / 2;
  };

  return (
    <details className="sim-details" onToggle={onToggle}>
      <summary>
        P&amp;L simulator
        <span className="sim-meta">
          NIFTY close {levelText(rows[0].close)} – {levelText(rows[rows.length - 1].close)}
          {expiries > 1 && ` on ${expiryLabel(nearestExpiry)}`}
        </span>
        {beText && (
          <span className="sim-meta">
            Breakeven {beText.value}
            {beText.percents && ` (${beText.percents})`}
          </span>
        )}
        {marks.map((mark) => (
          <span key={mark.key} className="sim-meta">
            {mark.label} <span className={signClass(mark.value)}>{money(mark.value)}</span> @ NIFTY{' '}
            <span className="sim-at">{closesLabel(mark.closes, simulation)}</span>
          </span>
        ))}
      </summary>
      <div className="sim-body">
        <div className="sim-scroll" ref={scrollRef}>
          <table className="sim-table">
            <caption className="visually-hidden">
              P&amp;L if NIFTY 50 closes at each price on {expiries > 1 ? `the ${expiryLabel(nearestExpiry)}` : 'the'}{' '}
              expiry
            </caption>
            <thead>
              <tr>
                <th scope="col" className="num">NIFTY close</th>
                <th scope="col" className="num">P&amp;L</th>
                <th scope="col" className="num">From LTP</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ close, pnl }, i) => (
                <Fragment key={close}>
                  {dividers(i === 0 ? -Infinity : rows[i - 1].close, close)}
                  <tr className={rowClass(pnl)}>
                    <td className="num">{levelText(close)}</td>
                    <td className={`num ${signClass(pnl)}`.trim()}>{pnl === null ? '—' : money(pnl)}</td>
                    <td className="num sim-pct">{ltp === null ? '—' : percentFrom(close, ltp)}</td>
                  </tr>
                </Fragment>
              ))}
              {dividers(rows[rows.length - 1].close, Infinity)}
            </tbody>
          </table>
        </div>
        <ul className="sim-facts">
          {ltp !== null && (
            <li>
              <span className="sim-swatch is-ltp" aria-hidden="true" />
              NIFTY LTP <strong>{money(ltp)}</strong>, between the closes either side of it; pinned to the table&rsquo;s
              top or bottom edge while scrolled out of view
            </li>
          )}
          {breakeven && <BreakevenFact breakeven={breakeven} ltp={ltp} />}
          {marks.map((mark) => (
            <li key={mark.key}>
              <span className={`sim-swatch is-${mark.key}`} aria-hidden="true" />
              {mark.label} <strong className={signClass(mark.value)}>{money(mark.value)}</strong> at NIFTY{' '}
              {closesLabel(mark.closes, simulation)}
            </li>
          ))}
          <li>
            Closes from {EDGE_PERCENT} below the lowest strike ({levelText(low)}) to {EDGE_PERCENT} above the highest (
            {levelText(high)}), rounded to the nearest {SIMULATOR_STEP}, every {SIMULATOR_STEP} points
          </li>
          <li>
            At each close, {settling} in the money (CE: close − strike, PE: strike − close), or
            ₹{OTM_EXPIRY_VALUE.toFixed(2)} out of the money
            {expiries > 1 && '; later expiries stay at their live LTP, since they would still be trading'}
          </li>
          <li>
            Breakevens are exact (not rounded to {SIMULATOR_STEP}), even outside the table&rsquo;s range
          </li>
          <li>
            % (From LTP, and beside each breakeven) is the distance from the NIFTY LTP: − below it, + above it
          </li>
          <li>Each row counts with the side it shows (flips included)</li>
          {missing > 0 && (
            <li>
              {missing} row{missing === 1 ? ' has' : 's have'} no entry price
              {expiries > 1 && ' (or, for a later expiry, no live price)'}, so {missing === 1 ? 'it is' : 'they are'}{' '}
              left out
            </li>
          )}
        </ul>
      </div>
    </details>
  );
}
