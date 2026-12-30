import { legPnlFigure, legPnlRows, pnlFigure } from '../lib/legPnl.js';

const SIDES = [
  { key: 'buy', label: 'BUY' },
  { key: 'sell', label: 'SELL' },
];

/** The ⓘ beside a CE / PE × BUY / SELL amount. It only marks the spot for now: its tooltip comes later. */
function TipIcon() {
  return (
    <svg className="tip-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
      <path d="M8 7.2v4.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * P&L of the pasted positions by option type and side, every position whatever the filter: + profit in green, - loss
 * in red. `sums` is { CE: { buy, sell }, PE: { buy, sell }, missing, pending }, from legPnl() for the live P&L or
 * expiryPnl() for the expiry P&L; `heading` is what the corner cell says and `label` names the table. With `booked`
 * (a booked P&L to add, null for none), it and Net = Total + booked come under the Total row.
 */
export default function LegPnlTable({
  sums,
  heading = 'P&L',
  label = 'Live P&L by option type and side',
  booked = null,
}) {
  const [ce, pe, total] = legPnlRows(sums);
  const bookedFigure = booked === null ? null : pnlFigure(booked);
  const amount = (value, className, key) => {
    const { text, sign } = legPnlFigure(sums, value);
    return (
      <td key={key} className={[className, sign].filter(Boolean).join(' ')}>
        {text}
      </td>
    );
  };
  return (
    <table className="lots-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col" className="lots-corner">{heading}</th>
          {SIDES.map((side) => (
            <th scope="col" key={side.key}>
              <span className={`side-tag is-${side.key}`}>{side.label}</span>
            </th>
          ))}
          <th scope="col" className="lots-total" title="BUY + SELL">Total</th>
        </tr>
      </thead>
      <tbody>
        {[ce, pe].map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            {SIDES.map((side) => {
              const { text, sign } = legPnlFigure(sums, row[side.key]);
              return (
                <td key={side.key} className="leg-pnl">
                  <span className={sign || undefined}>{text}</span>
                  <TipIcon />
                </td>
              );
            })}
            {amount(row.total, 'lots-total')}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          {/* Lined up with the amounts above, which have the ⓘ after them */}
          {SIDES.map((side) => amount(total[side.key], 'leg-pnl-total', side.key))}
          {amount(total.total, 'lots-total')}
        </tr>
        {booked !== null && (
          <>
            <tr className="leg-pnl-booked">
              <th scope="row" colSpan={3} title="P&L of the trades already closed: one amount, with no CE / PE or side">
                + Booked
              </th>
              <td className={['lots-total', bookedFigure.sign].filter(Boolean).join(' ')}>{bookedFigure.text}</td>
            </tr>
            <tr>
              <th scope="row" colSpan={3} title="Total + booked P&L">Net</th>
              {amount(total.total + booked, 'lots-total')}
            </tr>
          </>
        )}
      </tfoot>
    </table>
  );
}

/** Says how many rows are left out of the P&L for want of a live price or an entry price. */
export function LegPnlNote({ sums }) {
  if (sums.pending || sums.missing === 0) return null;
  const one = sums.missing === 1;
  return (
    <p className="delta-note">
      {sums.missing} row{one ? ' has' : 's have'} no live P&amp;L (no price from Angel One, or no entry price in the
      sheet), so {one ? 'it is' : 'they are'} left out of the CE / PE P&amp;L.
    </p>
  );
}
