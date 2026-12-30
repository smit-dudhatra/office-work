import { useState } from 'react';
import { formatCell } from '../lib/columns.js';
import { EXPIRY_PNL_UNITS } from '../lib/expiryPnl.js';
import { expiryLabel, OTM_EXPIRY_VALUE } from '../lib/positions.js';
import LegPnlTable from './LegPnlTable.jsx';

const UNIT_KEY = 'expiry-pnl-unit';
const TWO_DECIMALS = { type: 'number', decimals: 2 };

function readUnit() {
  try {
    return localStorage.getItem(UNIT_KEY) === 'points' ? 'points' : 'qty';
  } catch {
    return 'qty';
  }
}

/** The unit the expiry P&L table shows ('points' or 'qty'), remembered in this browser. Returns [unit, setUnit]. */
export function useExpiryPnlUnit() {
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

/** The close the table settles at, under its name: "08 Dec close @ 25,595.15" ('…' until NIFTY has its LTP). */
export function expiryBasis(expiry, spot) {
  return `${expiryLabel(expiry)} close @ ${spot === null ? '…' : formatCell(spot, TWO_DECIMALS)}`;
}

/**
 * P&L of the pasted positions by option type and side if NIFTY closes at its LTP (`spot`) on `expiry`, every position
 * whatever the filter. `sums` is what expiryPnl() gives for `unit` ('points' or 'qty'); `onUnit` switches it.
 * `laterExpiries` is true when the sheet has expiries after `expiry`; `booked` is the booked P&L to add under the
 * Total (null for none).
 */
export default function ExpiryPnlTable({ sums, unit, onUnit, expiry, spot, laterExpiries, booked }) {
  const title =
    `If NIFTY 50 closes at its LTP on ${expiryLabel(expiry)}, each option is worth what it is in the money ` +
    `(CE: NIFTY − strike, PE: strike − NIFTY), or ₹${OTM_EXPIRY_VALUE.toFixed(2)} out of the money.` +
    (laterExpiries ? '\nLater expiries are at their live LTP, since they would still be trading.' : '');
  return (
    <LegPnlTable
      sums={sums}
      booked={booked}
      label="Expiry P&L by option type and side"
      heading={
        <>
          <span title={title}>Expiry P&amp;L</span>
          <span className="unit-toggle" role="group" aria-label="Show the expiry P&L in">
            {EXPIRY_PNL_UNITS.map((option) => (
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
          <span className="sd-basis">{expiryBasis(expiry, spot)}</span>
        </>
      }
    />
  );
}

/** Says how many rows are left out of the expiry P&L, and why. */
export function ExpiryPnlNote({ sums, unit, laterExpiries }) {
  if (sums.pending || sums.missing === 0) return null;
  const one = sums.missing === 1;
  const reasons = [
    'no entry price in the sheet',
    ...(laterExpiries ? ['no live price for a later expiry'] : []),
    ...(unit === 'points' ? ['no lot size'] : []),
  ];
  return (
    <p className="delta-note">
      {sums.missing} row{one ? ' is' : 's are'} left out of the CE / PE expiry P&amp;L ({reasons.join(', or ')}).
    </p>
  );
}
