import { useState } from 'react';
import { formatMoneyness, MONEYNESS_UNITS, moneynessRows } from '../lib/moneyness.js';

const UNIT_KEY = 'moneyness-unit';

function readUnit() {
  try {
    return localStorage.getItem(UNIT_KEY) === 'qty' ? 'qty' : 'lots';
  } catch {
    return 'lots';
  }
}

/** The unit the moneyness table shows ('lots' or 'qty'), remembered in this browser. Returns [unit, setUnit]. */
export function useMoneynessUnit() {
  const [unit, setUnit] = useState(readUnit);
  function choose(next) {
    setUnit(next);
    try {
      localStorage.setItem(UNIT_KEY, next);
    } catch {
      // Not remembered; it still switches
    }
  }
  return [unit, choose];
}

/**
 * Time value and intrinsic value of the pasted positions by option type, BUY + and SELL −, every position whatever
 * the filter. `sums` is { CE: { time, intrinsic }, PE: { time, intrinsic }, missing, pending } for `unit`
 * ('lots' or 'qty'); `onUnit` switches it.
 */
export default function MoneynessTable({ sums, unit, onUnit }) {
  const figure = (value) => formatMoneyness(sums, value);
  const [ce, pe, total] = moneynessRows(sums);
  return (
    <table className="lots-table" aria-label="Time value and intrinsic value by option type">
      <thead>
        <tr>
          <th scope="col" className="lots-corner">
            Moneyness
            <span className="unit-toggle" role="group" aria-label="Multiply by">
              {MONEYNESS_UNITS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={unit === option.key}
                  title={option.title}
                  onClick={() => onUnit(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </span>
          </th>
          <th scope="col" title="LTP − intrinsic value">Time Value</th>
          <th scope="col" title="CE: NIFTY − strike, PE: strike − NIFTY; 0 when out of the money">Intrinsic Value</th>
          <th scope="col" className="lots-total" title="Time value + intrinsic value">Total</th>
        </tr>
      </thead>
      <tbody>
        {[ce, pe].map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            <td>{figure(row.time)}</td>
            <td>{figure(row.intrinsic)}</td>
            <td className="lots-total">{figure(row.total)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td>{figure(total.time)}</td>
          <td>{figure(total.intrinsic)}</td>
          <td className="lots-total">{figure(total.total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** Says how many rows are left out of the moneyness for want of a live price (or, for lots, a lot size). */
export function MoneynessNote({ sums, unit }) {
  if (sums.pending || sums.missing === 0) return null;
  const one = sums.missing === 1;
  return (
    <p className="delta-note">
      {sums.missing} row{one ? ' has' : 's have'} no live price from Angel One{unit === 'lots' ? ' or no lot size' : ''},
      so {one ? 'it is' : 'they are'} left out of the moneyness.
    </p>
  );
}
