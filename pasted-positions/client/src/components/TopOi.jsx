import { useState } from 'react';
import { useLoginReport } from '../lib/angelLogin.js';
import { formatCell } from '../lib/columns.js';
import { expiryLabel } from '../lib/positions.js';
import { OI_ORDERS, formatLakhs, formatOi, topOiRows } from '../lib/topOi.js';

const WHOLE = { type: 'number', decimals: 0 };
const OPEN_KEY = 'top-oi-open';
const ORDER_KEY = 'top-oi-order';
const TOP_COUNT = 3;

function readStored(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered in a private window; it still switches
  }
}

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function statusText({ status, message, source, oi }) {
  switch (status) {
    case 'live':
      return `Live from ${source === 'angel' ? 'Angel One (fallback)' : 'Upstox'}${oi?.updatedAt ? ` · ${timeLabel(oi.updatedAt)}` : ''}`;
    case 'closed':
      return `Market closed${oi?.updatedAt ? ` · last OI ${timeLabel(oi.updatedAt)}` : ''}`;
    case 'connecting':
      return `Connecting to ${source === 'angel' ? 'Angel One' : 'Upstox'}…`;
    case 'needs-login':
      return 'Waiting for Angel One login';
    default:
      return message;
  }
}

/** "No OI yet for 2 CE and 1 PE of the 21 strikes", or null when every option has one. */
function missingNote(oi) {
  const missing = ['CE', 'PE'].map((type) => [oi.strikes - oi.known[type], type]).filter(([count]) => count > 0);
  if (!missing.length) return null;
  const parts = missing.map(([count, type]) => `${count} ${type}`).join(' and ');
  return `No OI yet for ${parts} of the ${oi.strikes} strikes; they are left out of the ranking until it comes.`;
}

/** Why the positions' expiry isn't the one shown, or null when it is (or the nearest was asked for). */
function fallbackNote(oi) {
  if (!oi.requested || oi.requested === oi.expiry) return null;
  return (
    `Every position expires on ${expiryLabel(oi.requested)}, which isn't trading (it has ended, or Angel One doesn't ` +
    `list it), so this is the nearest expiry, ${expiryLabel(oi.expiry)}.`
  );
}

/**
 * The NIFTY strikes with the most CE and PE open interest, side by side: the expiry of the positions when they all
 * have the same one, else the nearest; the strike nearest the NIFTY LTP and 10 listed strikes either side of it, as
 * angel_nifty_oi.py ranks them. A Desc | Asc switch orders the top 3 by OI, shown in lakhs. `live` comes from
 * useLiveOi.
 */
export default function TopOi({ live }) {
  const { oi } = live;
  const [open, setOpen] = useState(() => readStored(OPEN_KEY, 'true') !== 'false');
  const [order, setOrder] = useState(() => (readStored(ORDER_KEY, 'desc') === 'asc' ? 'asc' : 'desc'));
  useLoginReport('oi', live);

  function toggle() {
    setOpen((prev) => {
      store(OPEN_KEY, String(!prev));
      return !prev;
    });
  }

  function choose(next) {
    setOrder(next);
    store(ORDER_KEY, next);
  }

  const rows = oi ? topOiRows(oi, order) : [];
  const note = oi && missingNote(oi);
  const fallback = oi && fallbackNote(oi);
  const pinned = Boolean(oi?.requested) && oi.requested === oi.expiry;
  const strike = (value) => formatCell(value, WHOLE);

  return (
    <section className="table-card daily-card" aria-label={`Top ${TOP_COUNT} NIFTY open interest`}>
      <div className="daily-head">
        <div className="daily-title">
          <strong>Top {TOP_COUNT} OI</strong>
          {oi && (
            <span
              className="toolbar-count"
              title={
                `Ranked across ${oi.strikes} strikes of the ${expiryLabel(oi.expiry)} expiry ` +
                `(${pinned ? 'the one every position has' : 'the nearest'}): ${strike(oi.atm)}, the strike ` +
                `nearest the NIFTY LTP, and ${oi.eachSide} listed strikes either side. The range moves once NIFTY is more ` +
                'than a strike from its centre. Ties go to the lower strike.'
              }
            >
              NIFTY {expiryLabel(oi.expiry)}
              {pinned && ' (positions)'} · ATM {strike(oi.atm)} ± {oi.eachSide} ({strike(oi.from)} – {strike(oi.to)})
            </span>
          )}
        </div>
        <span className="unit-toggle oi-order" role="group" aria-label="Order by OI">
          {OI_ORDERS.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={order === option.key}
              title={option.title}
              onClick={() => choose(option.key)}
            >
              {option.label}
            </button>
          ))}
        </span>
        <div className="delta-status" role="status">
          <span className={`status-dot is-${live.status}`} aria-hidden="true" />
          <span>{statusText(live)}</span>
        </div>
        <button type="button" className="btn btn-ghost btn-small daily-toggle" aria-expanded={open} onClick={toggle}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>

      {open && oi && (
        <div className="oi-body">
          {rows.length ? (
            <table className="lots-table oi-table" aria-label={`Top ${TOP_COUNT} strikes by CE and PE open interest`}>
              <thead>
                <tr>
                  <th scope="col" className="lots-corner" title="1 = the most OI of that side">
                    Rank
                  </th>
                  <th scope="col">CE Strike</th>
                  <th scope="col" title="In lakhs (1 L = 1,00,000); hover a figure for the exact OI">CE OI</th>
                  <th scope="col" className="oi-split">PE Strike</th>
                  <th scope="col" title="In lakhs (1 L = 1,00,000); hover a figure for the exact OI">PE OI</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.rank}>
                    <th scope="row">{row.rank}</th>
                    <td>{row.CE ? strike(row.CE.strike) : '—'}</td>
                    <td title={row.CE ? formatOi(row.CE.oi) : undefined}>{row.CE ? formatLakhs(row.CE.oi) : '—'}</td>
                    <td className="oi-split">{row.PE ? strike(row.PE.strike) : '—'}</td>
                    <td title={row.PE ? formatOi(row.PE.oi) : undefined}>{row.PE ? formatLakhs(row.PE.oi) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="delta-note">Waiting for the open interest of the strikes…</p>
          )}
          {rows.length > 0 && note && <p className="delta-note">{note}</p>}
          {fallback && <p className="delta-note">{fallback}</p>}
        </div>
      )}
    </section>
  );
}
