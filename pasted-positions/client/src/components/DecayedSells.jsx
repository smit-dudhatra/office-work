import { useState } from 'react';
import {
  DECAY_COLUMNS,
  DECAY_DEFAULT,
  decayCells,
  decayTotalCells,
  strikeText,
} from '../lib/decay.js';
import { expiryLabel } from '../lib/positions.js';

const THRESHOLD_KEY = 'decay-threshold';

function readThreshold() {
  try {
    const saved = localStorage.getItem(THRESHOLD_KEY);
    const value = saved === null ? NaN : Number(saved);
    return Number.isInteger(value) && value >= 0 && value <= 100 ? value : DECAY_DEFAULT;
  } catch {
    return DECAY_DEFAULT;
  }
}

/** The slider's % (0 to 100), remembered in this browser. Returns [threshold, setThreshold]. */
export function useDecayThreshold() {
  const [threshold, setThreshold] = useState(readThreshold);
  function choose(next) {
    setThreshold(next);
    try {
      localStorage.setItem(THRESHOLD_KEY, String(next));
    } catch {
      // Not remembered; the slider still moves
    }
  }
  return [threshold, choose];
}

const plural = (count, one, many) => (count === 1 ? one : many);

function Notes({ decay }) {
  const notes = [];
  const { waiting, missing, noSellPrice, noLotSize } = decay;
  if (waiting) notes.push(`${waiting} ${plural(waiting, 'sell is', 'sells are')} still waiting for a first live price.`);
  if (missing) {
    notes.push(
      `${missing} ${plural(missing, 'sell has', 'sells have')} no live price from Angel One, so ${plural(missing, 'it is', 'they are')} left out.`,
    );
  }
  if (noSellPrice) {
    notes.push(
      `${noSellPrice} ${plural(noSellPrice, 'sell has', 'sells have')} no Sell Price to measure the decay from, so ${plural(noSellPrice, 'it is', 'they are')} left out.`,
    );
  }
  if (noLotSize) {
    notes.push(
      `${noLotSize} ${plural(noLotSize, 'row has', 'rows have')} no lot size, so ${plural(noLotSize, 'its', 'their')} lots and points are left out of the total.`,
    );
  }
  return notes.map((note) => (
    <p key={note} className="delta-note">
      {note}
    </p>
  ));
}

/**
 * SELL positions (flips included) whose live LTP is more than `threshold` % below their sell price, most decayed
 * first, every position whatever the filter. The slider sets `threshold` through `onThreshold`. `decay` is what
 * decayedSells() returns; `lotSizesPending` is true while the lot sizes load.
 */
export default function DecayedSells({ decay, threshold, onThreshold, lotSizesPending }) {
  const { rows, sells, waiting } = decay;
  const totals = decayTotalCells(decay);
  return (
    <section className="decay-section" aria-label="Sold options decayed more than the chosen percentage">
      <div className="decay-head">
        <strong className="decay-title">Decayed sells</strong>
        <label className="decay-slider">
          <span className="decay-slider-label">More than</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={threshold}
            aria-valuetext={`${threshold}%`}
            onChange={(event) => onThreshold(Number(event.target.value))}
          />
          <output className="decay-value">{threshold}%</output>
        </label>
        <span className="decay-meta">
          {rows.length} of {sells} {plural(sells, 'sell', 'sells')}
        </span>
      </div>

      {rows.length > 0 ? (
        <div className="decay-scroll">
          <table className="decay-table" aria-label={`Sells decayed more than ${threshold}%`}>
            <thead>
              <tr>
                <th scope="col" className="num" title="Row number in the pasted table">#</th>
                <th scope="col">Expiry</th>
                <th scope="col" className="num">Strike</th>
                <th scope="col">Type</th>
                {DECAY_COLUMNS.map((column) => (
                  <th key={column.key} scope="col" className="num" title={column.title}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.n}>
                  <td className="num decay-n">{row.n}</td>
                  <td>{expiryLabel(row.expiry)}</td>
                  <td className="num">{strikeText(row.strike)}</td>
                  <td className="decay-type">{row.type}</td>
                  {decayCells(row, lotSizesPending).map((cell) => (
                    <td key={cell.key} className={`num ${cell.sign}`.trim()}>
                      {cell.text}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={4}>Total</th>
                {totals.map((cell) => (
                  <td key={cell.key} className={`num ${cell.sign}`.trim()}>
                    {cell.text}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <p className="decay-empty">
          {waiting
            ? 'Waiting for live prices…'
            : `No sell has decayed more than ${threshold}%.`}
        </p>
      )}
      <Notes decay={decay} />
    </section>
  );
}
