import { useEffect, useState } from 'react';
import { probabilityTable, sdTable } from '../lib/stdDev.js';

const CLOCK_MS = 30_000;

/** The time now (ms), updated every 30 seconds, so the time to expiry runs down while NIFTY doesn't tick. */
export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The expected move of NIFTY 50 to the nearest expiry (1 SD and 2 SD from the ATM IV) and the probabilities on that
 * expiry for the positions. `state` is what standardDeviation() gives.
 */
export default function StdDevTable({ state }) {
  const sd = sdTable(state);
  const odds = probabilityTable(state);
  return (
    <>
      <table className="lots-table sd-table" aria-label="Standard deviation of NIFTY 50 to the expiry">
        <thead>
          <tr>
            <th scope="col" className="lots-corner" title={sd.title || undefined}>
              Std Deviation
              <span className="sd-basis">{sd.basis}</span>
            </th>
            <th scope="col" title="1 SD = NIFTY LTP × ATM IV × √(days to expiry ÷ 365)">Points</th>
            <th scope="col" title="NIFTY LTP − the SD">Lower</th>
            <th scope="col" title="NIFTY LTP + the SD">Upper</th>
            <th scope="col" className="lots-total" title="Probability NIFTY closes the expiry between Lower and Upper">
              Probability
            </th>
          </tr>
        </thead>
        <tbody>
          {sd.rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.label}</th>
              <td>{row.points}</td>
              <td>{row.lower}</td>
              <td>{row.upper}</td>
              <td className="lots-total">{row.probability}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="lots-table sd-table" aria-label="Probabilities on the expiry">
        <thead>
          <tr>
            <th scope="col" className="lots-corner">{odds.heading}</th>
            <th scope="col">NIFTY</th>
            <th scope="col" title="How many SDs the level is from the NIFTY LTP: below negative, above positive">
              SD away
            </th>
            <th scope="col" className="lots-total">Probability</th>
          </tr>
        </thead>
        <tbody>
          {odds.rows.map((row) => (
            <tr key={row.key} title={row.title || undefined}>
              <th scope="row">{row.label}</th>
              <td className="sd-level">{row.level}</td>
              <td>{row.sds}</td>
              <td className="lots-total">{row.probability}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
