import { formatPoints, pointsRows } from '../lib/points.js';

/**
 * Live LTP × lots of the pasted positions by option type and side, every position whatever the filter.
 * `points` is { CE: { sell, buy }, PE: { sell, buy }, missing, pending }: `missing` counts rows with no live price
 * or no lot size, `pending` is true while live prices or lot sizes are still loading.
 */
export default function PointsTable({ points }) {
  const figure = (value) => formatPoints(points, value);
  const [ce, pe, total] = pointsRows(points);
  return (
    <table className="lots-table" aria-label="Points (LTP × lots) by option type and side">
      <thead>
        <tr>
          <th scope="col" className="lots-corner">Points</th>
          <th scope="col">
            <span className="side-tag is-sell">SELL</span>
          </th>
          <th scope="col">
            <span className="side-tag is-buy">BUY</span>
          </th>
          <th scope="col" className="lots-total" title="SELL − BUY">Total</th>
        </tr>
      </thead>
      <tbody>
        {[ce, pe].map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            <td>{figure(row.sell)}</td>
            <td>{figure(row.buy)}</td>
            <td className="lots-total">{figure(row.total)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td>{figure(total.sell)}</td>
          <td>{figure(total.buy)}</td>
          <td className="lots-total">{figure(total.total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** Says how many rows are left out of the points for want of a live price or a lot size. */
export function PointsNote({ points }) {
  if (points.pending || points.missing === 0) return null;
  const one = points.missing === 1;
  return (
    <p className="delta-note">
      {points.missing} row{one ? ' has' : 's have'} no live price from Angel One or no lot size, so{' '}
      {one ? 'it is' : 'they are'} left out of the points.
    </p>
  );
}
