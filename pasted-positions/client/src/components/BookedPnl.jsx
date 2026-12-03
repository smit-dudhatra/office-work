import { useState } from 'react';
import { formatCell, roundTo, signClass } from '../lib/columns.js';
import { expiryLabel, expiryOrder } from '../lib/positions.js';

const TWO_DECIMALS = { type: 'number', decimals: 2 };
const ADD_KEY = 'add-booked-pnl';
const MANUAL_KEY = 'booked-manual';
const NO_MANUAL = { on: false, text: '' };

function readAdd() {
  try {
    return localStorage.getItem(ADD_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Whether the booked P&L is added to the expiry P&L, the max profit below / above the LTP, the breakeven and the P&L
 * simulator: off at first, then remembered in this browser. Returns [added, setAdded].
 */
export function useAddBooked() {
  const [added, setAdded] = useState(readAdd);
  function choose(next) {
    setAdded(next);
    try {
      localStorage.setItem(ADD_KEY, String(next));
    } catch {
      // Not remembered; the box still works
    }
  }
  return [added, choose];
}

/** The overrides typed by hand, by expiry: { '08DEC2026': { on, text } }. */
function readManual() {
  try {
    const saved = JSON.parse(localStorage.getItem(MANUAL_KEY));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

/** Today as expiryOrder gives an expiry: 20261203. */
function todayOrder() {
  const now = new Date();
  return now.getFullYear() * 10_000 + (now.getMonth() + 1) * 100 + now.getDate();
}

/**
 * The booked P&L typed by hand for `expiry` ("08DEC2026"), used instead of the Total sheet's when `on`:
 * [{ on, text }, change]. `change({ on })` / `change({ text })` updates it. Remembered in this browser for that
 * expiry only, so a new nearest expiry starts empty and unticked; past expiries are forgotten.
 */
export function useManualBooked(expiry) {
  const [all, setAll] = useState(readManual);
  const saved = expiry ? all[expiry] : null;
  const manual = saved
    ? { on: saved.on === true, text: typeof saved.text === 'string' ? saved.text : '' }
    : NO_MANUAL;
  function change(next) {
    if (!expiry) return;
    const today = todayOrder();
    const kept = Object.fromEntries(
      Object.entries({ ...all, [expiry]: { ...manual, ...next } }).filter(
        ([code]) => code === expiry || expiryOrder(code) >= today,
      ),
    );
    setAll(kept);
    try {
      localStorage.setItem(MANUAL_KEY, JSON.stringify(kept));
    } catch {
      // Not remembered; the override still works until the page is reloaded
    }
  }
  return [manual, change];
}

/** "12 rows", "1 row". */
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const money = (value) => (value === null ? '—' : formatCell(value, TWO_DECIMALS));

/**
 * The Total sheet's booked P&L as shown: { value, sub, title }. `value` is the sum (a number), or '…' / '—' with
 * `sub` saying why there is none.
 */
function sheetFigure(booked, expiry, hasPrices) {
  const sheet = booked.sheet ?? 'Total';
  if (booked.state === 'loading') return { value: '…', sub: 'reading the Total sheet' };
  if (booked.state === 'off' || booked.state === 'missing') {
    return {
      value: '—',
      sub: 'no Total sheet',
      title:
        booked.state === 'off'
          ? 'There is no Total sheet here (pasted cells, or a dropped file without one). Tick Manual to type the ' +
            'booked P&L.'
          : 'The workbook has no sheet named Total. It is looked for again every 10 seconds. Tick Manual to type ' +
            'the booked P&L.',
    };
  }
  if (!booked.sum) return { value: '—', sub: 'Total sheet not read', title: booked.message || undefined };
  if (booked.sum.missing) {
    const wanted = booked.sum.missing.map((name) => (name === 'Expiry' ? '"Expiry"' : '"P&L" or "PnL"'));
    return {
      value: '—',
      sub: `no ${booked.sum.missing.join(' / ')} column`,
      title:
        `The ${sheet} sheet has no ${booked.sum.missing.join(' and ')} column (a header with ` +
        `${wanted.join(' and ')} in it), so its rows can't be added up.`,
    };
  }
  const { pnl, rows, blank, expiryLabel: expiryColumn, pnlLabel } = booked.sum;
  return {
    value: pnl,
    sub: `${plural(rows, 'row')} in ${sheet}`,
    title: [
      `The ${pnlLabel} cells of the ${sheet} sheet added up, over its rows whose ${expiryColumn} is ${expiry}: ` +
        `${plural(rows, 'row')}.`,
      blank > 0 &&
        `${plural(blank, 'row')} of ${expiry} ${blank === 1 ? 'has' : 'have'} no ${pnlLabel} value, so ` +
          `${blank === 1 ? 'it is' : 'they are'} left out.`,
      `${expiry} is the nearest expiry in the positions sheet, the one the Expiry P&L settles.`,
      hasPrices && 'Net P&L = Booked P&L + Live P&L.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/**
 * The booked P&L that counts, as shown: the amount typed by hand while Manual is ticked (with the Total sheet's
 * figure under it, for reference), else the Total sheet's.
 */
function bookedFigure(booked, expiry, hasPrices, manual) {
  const sheet = sheetFigure(booked, expiry, hasPrices);
  if (!manual.on) return sheet;
  const sheetLine = typeof sheet.value === 'number' ? `Total sheet: ${money(sheet.value)}` : sheet.sub;
  if (booked.amount === null) {
    return {
      value: '—',
      sub: sheetLine,
      title: 'Manual is ticked: type the booked P&L in the box beside, e.g. -12,500.50. The Total sheet is not used.',
    };
  }
  return {
    value: booked.amount,
    sub: sheetLine,
    title: [
      `Typed by hand for ${expiry}, used instead of the Total sheet's sum (untick Manual to use the sheet again).`,
      typeof sheet.value === 'number' ? `The Total sheet's sum is ${money(sheet.value)}.` : `Total sheet: ${sheet.sub}.`,
      hasPrices && 'Net P&L = Booked P&L + Live P&L.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/** The line under the amount typed by hand. */
function manualHint(manual, invalid) {
  if (!manual.on) return 'tick to use it';
  if (invalid) return 'not a number';
  return manual.text.trim() ? 'used instead of the Total sheet' : 'type an amount';
}

/**
 * The booked P&L for the nearest expiry, the net P&L (booked + live), the manual override (a box to tick and an
 * amount to type, used instead of the Total sheet's sum), and the box that adds the booked P&L to the expiry P&L, the
 * max profit below / above the LTP, the breakeven and the P&L simulator.
 * `booked` is { state, sheet, message, sum, amount } from DataTable (`amount` is what counts: the typed amount while
 * Manual is ticked, else the sheet's sum; null when there's none), `expiry` the nearest expiry ("08DEC2026"),
 * `livePnl` the live P&L of the positions (null until known), `hasPrices` whether the sheet has the Buy / Sell Price
 * columns (without them there's no live or expiry P&L), `manual` / `onManual` the override ({ on, text }, from
 * useManualBooked), `added` / `onAdded` the add-to box.
 */
export default function BookedPnl({ booked, expiry, livePnl, hasPrices, manual, onManual, added, onAdded }) {
  const label = expiryLabel(expiry);
  const figure = bookedFigure(booked, label, hasPrices, manual);
  const { amount } = booked;
  const netPnl = amount !== null && livePnl !== null ? amount + livePnl : null;
  const invalid = manual.on && manual.text.trim() !== '' && amount === null;
  return (
    <section className="booked-section" aria-label="Booked P&L">
      <dl className="delta-figures">
        <div>
          <dt>
            Booked P&amp;L ({label})
            {manual.on && <span className="booked-tag">manual</span>}
          </dt>
          <dd
            className={[figure.title && 'has-tip', amount !== null && signClass(roundTo(amount, 2))]
              .filter(Boolean)
              .join(' ') || undefined}
            title={figure.title}
          >
            {amount !== null ? money(amount) : figure.value}
            <span className="delta-sub">{figure.sub}</span>
          </dd>
        </div>
        {hasPrices && amount !== null && (
          <div>
            <dt>Net P&amp;L (Booked + Live)</dt>
            <dd
              className={['has-tip', netPnl !== null && signClass(roundTo(netPnl, 2))].filter(Boolean).join(' ')}
              title={`Booked P&L ${money(amount)} + Live P&L ${money(livePnl)}`}
            >
              {money(netPnl)}
            </dd>
          </div>
        )}
        <div className="booked-manual">
          <dt>
            <label className="booked-check">
              <input type="checkbox" checked={manual.on} onChange={(event) => onManual({ on: event.target.checked })} />
              Manual booked P&amp;L
            </label>
          </dt>
          <dd>
            <input
              type="text"
              inputMode="decimal"
              className="search booked-input"
              placeholder="e.g. -12,500"
              spellCheck={false}
              autoComplete="off"
              value={manual.text}
              onChange={(event) => onManual({ text: event.target.value })}
              aria-label={`Booked P&L for ${label}, typed by hand`}
              aria-invalid={invalid ? 'true' : undefined}
              title={`Used instead of the Total sheet's sum while Manual is ticked. Remembered for ${label} only.`}
            />
            <span className="delta-sub">{manualHint(manual, invalid)}</span>
          </dd>
        </div>
      </dl>
      {hasPrices && (
        <label className="booked-add booked-check">
          <input
            type="checkbox"
            checked={added}
            disabled={amount === null}
            onChange={(event) => onAdded(event.target.checked)}
          />
          <span>
            Add booked P&amp;L to Expiry P&amp;L, Max profit below / above LTP, Breakeven and the P&amp;L simulator
          </span>
        </label>
      )}
      {booked.message && !manual.on && (
        <p className="delta-note">
          Total sheet: {booked.message}
          {booked.sum ? ' The last read is shown.' : ''}
        </p>
      )}
    </section>
  );
}
