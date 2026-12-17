import { useMemo, useState } from 'react';
import { bookedPnl, parseAmount } from '../lib/booked.js';
import { downloadFile, formatCell, isSignColored, isSummable, roundTo, signClass, toCsv } from '../lib/columns.js';
import { decayCells, DECAY_COLUMNS, decayedSells, decayTotalCells, optionText } from '../lib/decay.js';
import { fillStyle } from '../lib/fills.js';
import { liveRequest, LOTS_COLUMN_RE, PNL_COLUMN_RE, pnlAt, readPositions, settledPnl } from '../lib/positions.js';
import { useLoginReport } from '../lib/angelLogin.js';
import { formatLots, lotsRows } from '../lib/lots.js';
import { emptyMoneyness, formatMoneyness, intrinsicValue, MONEYNESS_UNITS, moneynessRows } from '../lib/moneyness.js';
import { buySellDistance, firstSold, niftyRows } from '../lib/niftyNow.js';
import { formatPoints, pointsRows } from '../lib/points.js';
import { maxProfitAround, simulate, withBooked } from '../lib/simulator.js';
import { tableSnapshot } from '../lib/snapshot.js';
import { atmIv, probabilityTable, sdTable, standardDeviation } from '../lib/stdDev.js';
import { useLotSizes } from '../lib/useLotSizes.js';
import { useMargin } from '../lib/useMargin.js';
import BookedPnl, { useAddBooked, useManualBooked } from './BookedPnl.jsx';
import DecayedSells, { useDecayThreshold } from './DecayedSells.jsx';
import DeltaSummary, { useShowDistance } from './DeltaSummary.jsx';
import LotsTable, { LotsNote } from './LotsTable.jsx';
import MarginDetails from './MarginDetails.jsx';
import MoneynessTable, { MoneynessNote, useMoneynessUnit } from './MoneynessTable.jsx';
import PnlSimulator from './PnlSimulator.jsx';
import PointsTable, { PointsNote } from './PointsTable.jsx';
import StdDevTable from './StdDevTable.jsx';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Columns added to option positions: the side, the live delta of the option and of the row, and the P&L
const SIDE_COLUMN = { label: 'Side', type: 'text' };
const DELTA_COLUMNS = [
  { key: 'delta', label: 'Delta', type: 'number', decimals: 4 },
  { key: 'qty', label: 'Delta (qty)', type: 'number', decimals: 2 },
  { key: 'lots', label: 'Delta (lots)', type: 'number', decimals: 2 },
];
const PNL_COLUMN = { key: 'pnl', label: 'Live P&L', type: 'number', decimals: 2 };
const NO_FLIPS = new Set();
const NO_TOTAL_SHEET = { state: 'off' };

function isEmpty(value) {
  return value === null || value === '';
}

/** The sheet's lot size for a position, else the one Angel One lists for its expiry. */
function lotSizeOf(position, lotSizes) {
  return position.lotSize || lotSizes?.[position.expiry] || null;
}

function sumOf(entries, key) {
  const values = entries.map((entry) => entry[key]).filter((value) => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

/** A cell value the live feed has replaced (LTP, P&L) is shown to at least the paise. */
function liveFormat(column) {
  return { ...column, decimals: Math.max(column.decimals, 2) };
}

/** What a cell shows: the live value where the feed has replaced the pasted one. */
function valueAt(rows, deltas, n, i) {
  return deltas?.[n - 1]?.overrides[i] ?? rows[n - 1][i];
}

/** Columns the JPEG's Total row adds up: No. Lot and P&L. */
function isSnapshotTotal(column) {
  const label = column.label.trim();
  return column.type === 'number' && (LOTS_COLUMN_RE.test(label) || PNL_COLUMN_RE.test(label));
}

/** A pasted cell as the table shows it: the live value where the feed has replaced it (LTP, P&L), and its sign. */
function pastedCell(entry, row, i, column, colored) {
  const isLive = entry?.overrides[i] !== undefined;
  const value = isLive ? entry.overrides[i] : row[i];
  const numeric = column.type === 'number';
  return {
    numeric,
    isLtp: isLive && entry.ltpColumn === i,
    sign: numeric && colored ? signClass(isLive ? roundTo(value, 2) : value) : '',
    text: formatCell(value, isLive ? liveFormat(column) : column),
  };
}

function LiveCells({ entry, columns, onFlip }) {
  const lastKey = columns[columns.length - 1].key;
  if (!entry) {
    return (
      <>
        <td />
        {columns.map((column) => <td key={column.key} className={column.key === lastKey ? 'live-end' : undefined} />)}
      </>
    );
  }
  // Waiting for the first greeks / price, or Angel One doesn't list this option
  const missing = (key) => ((key === 'pnl' ? entry.priced : entry.loaded) ? '—' : '…');
  return (
    <>
      <td>
        <button
          type="button"
          className={`side-tag ${entry.buy ? 'is-buy' : 'is-sell'}${entry.flipped ? ' is-flipped' : ''}`}
          onClick={onFlip}
          title={
            entry.flipped
              ? 'Changed by you. Click to change back.'
              : `From the row colour. Click to make it ${entry.buy ? 'SELL' : 'BUY'}.`
          }
        >
          {entry.buy ? 'BUY' : 'SELL'}
        </button>
      </td>
      {columns.map((column) => {
        const value = entry[column.key];
        const sign = column.key === 'pnl' && value !== null ? signClass(roundTo(value, column.decimals)) : '';
        const unavailable = column.key === 'pnl' ? value === null : entry.qty === null;
        return (
          <td
            key={column.key}
            className={['num', sign, column.key === lastKey && 'live-end'].filter(Boolean).join(' ')}
            title={column.key === 'delta' && entry.iv ? `IV ${entry.iv.toFixed(2)}%` : undefined}
          >
            {value !== null ? formatCell(value, column) : unavailable ? missing(column.key) : ''}
          </td>
        );
      })}
    </>
  );
}

function SortIcon({ dir }) {
  return (
    <svg className={`sort-icon${dir ? ' is-active' : ''}`} viewBox="0 0 10 14" width="8" height="12" aria-hidden="true">
      <path d="M5 1 9 5H1z" opacity={dir === 'desc' ? 0.25 : 1} />
      <path d="M5 13 1 9h8z" opacity={dir === 'asc' ? 0.25 : 1} />
    </svg>
  );
}

/**
 * `nifty` is the latest NIFTY 50 daily update (null until there is one). `totalSheet` is the workbook's "Total" sheet
 * of closed trades, from useTotalSheet, for the booked P&L. `topOi` is the latest top open interest update (from
 * useLiveOi, null until there is one), for Max CE / PE OI in the header. `live` is useLiveGreeks for what
 * liveRequest() asks of the sheet's positions, `now` the time (ms) from useClock, for the time to expiry.
 */
export default function DataTable({
  sheet,
  title,
  exportName,
  onClear,
  live,
  now,
  nifty = null,
  totalSheet = NO_TOTAL_SHEET,
  topOi = null,
}) {
  const { columns, rows, notes, fills, headerFills } = sheet;
  const niftyLtp = nifty?.ltp ?? null;
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState(null); // { index, dir: 'asc' | 'desc' }

  const colored = useMemo(() => columns.map(isSignColored), [columns]);
  const summable = useMemo(() => columns.map(isSummable), [columns]);

  // Option positions with live deltas and P&L; null when the sheet isn't a list of options
  const read = useMemo(() => readPositions(sheet), [sheet]);
  const positions = read?.positions ?? null;
  const prices = read?.prices ?? null; // column indexes of buy price, sell price and P&L; null without both prices
  // `nearestExpiry` settles in the expiry P&L; later ones would still be trading. The page streams the greeks and
  // prices of these expiries (with the ATM strikes of the nearest, for the standard deviation) into `live`.
  const { expiries, nearest: nearestExpiry } = useMemo(() => liveRequest(read), [read]);
  useLoginReport('positions', live);
  const lotSizes = useLotSizes(expiries);
  const liveColumns = useMemo(() => (prices ? [...DELTA_COLUMNS, PNL_COLUMN] : DELTA_COLUMNS), [prices]);
  // Row numbers whose side was changed by hand. A sheet opened by path is read again as it changes: the flips last
  // while the positions stay the same (prices may move), and are dropped once a row is added, removed or edited, so
  // a flip never lands on another row.
  const flipKey = useMemo(
    () => JSON.stringify(positions?.map((p) => p && [p.expiry, p.strike, p.type, p.quantity, p.buy]) ?? null),
    [positions],
  );
  const [flips, setFlips] = useState(() => ({ key: flipKey, rows: NO_FLIPS }));
  const flipped = flips.key === flipKey ? flips.rows : NO_FLIPS;

  // Margin of every position with the side it shows (flips included), whatever the filter
  const marginPositions = useMemo(
    () =>
      (positions ?? []).flatMap((position, i) =>
        position
          ? [{
              expiry: position.expiry,
              strike: position.strike,
              type: position.type,
              quantity: position.quantity,
              buy: position.buy !== flipped.has(i + 1),
            }]
          : [],
      ),
    [positions, flipped],
  );
  const margin = useMargin(marginPositions);

  // Lots by side (flips included) and option type, for every position whatever the filter
  const lotCounts = useMemo(() => {
    if (!positions) return null;
    const counts = { sell: { CE: 0, PE: 0 }, buy: { CE: 0, PE: 0 }, missing: 0, pending: false };
    positions.forEach((position, i) => {
      if (!position) return;
      const lotSize = lotSizeOf(position, lotSizes);
      if (!lotSize) {
        if (lotSizes === null) counts.pending = true;
        else counts.missing += 1;
        return;
      }
      const buy = position.buy !== flipped.has(i + 1);
      counts[buy ? 'buy' : 'sell'][position.type] += position.quantity / lotSize;
    });
    return counts;
  }, [positions, flipped, lotSizes]);

  const deltas = useMemo(
    () =>
      positions?.map((position, i) => {
        if (!position) return null;
        const isFlipped = flipped.has(i + 1);
        const buy = position.buy !== isFlipped;
        const chain = live.greeks[position.expiry];
        const strike = `${position.strike}${position.type}`;
        const quote = chain?.strikes[strike];
        const qty = quote ? (buy ? 1 : -1) * quote.delta * position.quantity : null;
        // Prices tick with the live feed; delta follows the greeks poll
        const known = live.ltps[position.expiry];
        const ltp = prices ? known?.[strike] ?? null : null;
        const pnl = pnlAt(position, buy, ltp);
        const lotSize = lotSizeOf(position, lotSizes);
        // Shown in place of the pasted cells. The LTP goes in the price column opposite to the entry: a SELL's
        // entry is its sell price, so its LTP goes in the buy price column, and the other way round.
        const ltpColumn = ltp !== null ? (buy ? prices.sell : prices.buy) : null;
        const overrides = {};
        if (ltpColumn !== null) overrides[ltpColumn] = ltp;
        if (pnl !== null && prices.pnl !== null) overrides[prices.pnl] = pnl;
        return {
          buy,
          flipped: isFlipped,
          loaded: Boolean(chain),
          priced: Boolean(known && strike in known),
          delta: quote?.delta ?? null,
          iv: quote?.iv ?? null,
          qty,
          lots: qty !== null && lotSize ? qty / lotSize : null,
          ltp,
          ltpColumn,
          pnl,
          overrides,
        };
      }) ?? null,
    [positions, prices, flipped, live.greeks, live.ltps, lotSizes],
  );

  // Live LTP × lots by option type and side (flips included), for every position whatever the filter. Only with
  // price columns, since the LTP is only fetched then.
  const pointCounts = useMemo(() => {
    if (!deltas || !prices) return null;
    const counts = { CE: { sell: 0, buy: 0 }, PE: { sell: 0, buy: 0 }, missing: 0, pending: false };
    positions.forEach((position, i) => {
      if (!position) return;
      const entry = deltas[i];
      const lotSize = lotSizeOf(position, lotSizes);
      if (entry.ltp === null || !lotSize) {
        // Its price or the lot sizes are still loading, or Angel One has no price / lot size for it
        const loading = (entry.ltp === null && !entry.priced) || (!lotSize && lotSizes === null);
        if (loading) counts.pending = true;
        else counts.missing += 1;
        return;
      }
      counts[position.type][entry.buy ? 'buy' : 'sell'] += entry.ltp * (position.quantity / lotSize);
    });
    return counts;
  }, [positions, deltas, prices, lotSizes]);

  // Time value and intrinsic value (at the NIFTY LTP) by option type, BUY + and SELL − (flips included), × lots and
  // × quantity, for every position whatever the filter. Only with price columns, since the LTP is only fetched then.
  const moneyness = useMemo(() => {
    if (!deltas || !prices) return null;
    const sums = { lots: emptyMoneyness(), qty: emptyMoneyness() };
    positions.forEach((position, i) => {
      if (!position) return;
      const entry = deltas[i];
      const lotSize = lotSizeOf(position, lotSizes);
      const sizes = { lots: lotSize ? position.quantity / lotSize : null, qty: position.quantity };
      // Its price or NIFTY not in yet; Angel One having no price for it is a missing row instead
      const waiting = (entry.ltp === null && !entry.priced) || niftyLtp === null;
      const intrinsic = niftyLtp === null ? null : intrinsicValue(position, niftyLtp);
      const sign = entry.buy ? 1 : -1;
      for (const { key } of MONEYNESS_UNITS) {
        const sum = sums[key];
        const size = sizes[key];
        if (entry.ltp === null || intrinsic === null || size === null) {
          if (waiting || (size === null && lotSizes === null)) sum.pending = true;
          else sum.missing += 1;
          continue;
        }
        sum[position.type].intrinsic += sign * intrinsic * size;
        sum[position.type].time += sign * (entry.ltp - intrinsic) * size;
      }
    });
    return sums;
  }, [positions, deltas, prices, lotSizes, niftyLtp]);
  const [moneynessUnit, setMoneynessUnit] = useMoneynessUnit();

  // SELL positions (flips included) whose live LTP is more than the slider's % below their sell price, every position
  // whatever the filter. Only with price columns (the LTP is only fetched then) and at least one SELL.
  const [decayThreshold, setDecayThreshold] = useDecayThreshold();
  const decay = useMemo(() => {
    if (!deltas || !prices) return null;
    const found = decayedSells(positions, deltas, decayThreshold, (p) => lotSizeOf(p, lotSizes), lotSizes === null);
    return found.sells ? found : null;
  }, [positions, deltas, prices, decayThreshold, lotSizes]);

  // Booked P&L: the P&L of the Total sheet's rows of the nearest expiry, added up (`sum`, null until it has been
  // read; state 'off' when there's no Total sheet to read), or an amount typed by hand for that expiry, used instead
  // while Manual is ticked. `amount` is the one that counts, null when there's none. null without positions.
  const [manualBooked, setManualBooked] = useManualBooked(nearestExpiry);
  const booked = useMemo(() => {
    if (!nearestExpiry) return null;
    const sum = totalSheet.table ? bookedPnl(totalSheet.table, nearestExpiry) : null;
    const amount = manualBooked.on ? parseAmount(manualBooked.text) : sum && !sum.missing ? sum.pnl : null;
    return {
      state: totalSheet.state,
      sheet: totalSheet.sheet ?? null,
      message: totalSheet.message ?? '',
      sum,
      amount,
    };
  }, [totalSheet, nearestExpiry, manualBooked.on, manualBooked.text]);
  // With the box ticked (remembered in this browser), it's added to the expiry P&L, and so to the simulator, its max
  // profit below / above the LTP and the breakevens. null when not added, or there's no amount to add.
  const [addBooked, setAddBooked] = useAddBooked();
  const addedBooked = addBooked ? (booked?.amount ?? null) : null;

  // P&L if NIFTY expired at its LTP now: the nearest expiry's options at their expiry value, later ones at their
  // live LTP, plus the booked P&L when added. { pnl, missing }: rows with no entry price (or, for a later expiry, no
  // live price) are left out.
  const expiry = useMemo(() => {
    if (!deltas || !prices || niftyLtp === null) return { pnl: null, missing: 0 };
    const settled = settledPnl(positions, deltas, nearestExpiry, niftyLtp);
    return { ...settled, pnl: withBooked(settled.pnl, addedBooked) };
  }, [deltas, prices, positions, nearestExpiry, niftyLtp, addedBooked]);

  // The same settlement at every NIFTY close from 1% below the lowest strike to 1% above the highest
  const simulation = useMemo(
    () =>
      deltas && prices
        ? { ...simulate(positions, deltas, nearestExpiry, addedBooked), nearestExpiry, expiries: expiries.length }
        : null,
    [deltas, prices, positions, nearestExpiry, expiries, addedBooked],
  );
  // Its highest P&L at the closes below the NIFTY LTP and at those above it
  const aroundLtp = useMemo(
    () => (simulation ? maxProfitAround(simulation, niftyLtp) : null),
    [simulation, niftyLtp],
  );

  // SELL and BUY positions (flips included) with their live LTP: the SELLs for the first CE / PE in the header and the
  // JPEG, both for the CE / PE distance
  const { sold, bought } = useMemo(() => {
    const legs = { sold: [], bought: [] };
    (positions ?? []).forEach((position, i) => {
      if (!position) return;
      const leg = { expiry: position.expiry, strike: position.strike, type: position.type, ltp: deltas[i].ltp };
      legs[deltas[i].buy ? 'bought' : 'sold'].push(leg);
    });
    return legs;
  }, [positions, deltas]);
  const first = useMemo(() => firstSold(sold, niftyLtp), [sold, niftyLtp]);
  const distance = useMemo(() => buySellDistance(sold, bought), [sold, bought]);
  // Whether the CE / PE distance shows, in the header and the JPEG (remembered in this browser)
  const [showDistance, setShowDistance] = useShowDistance();

  // 1 SD / 2 SD of NIFTY to the nearest expiry from its ATM IV, and the probabilities on that expiry: its first SELL
  // CE / PE ending in the money, and a profit (between the breakevens)
  const atm = useMemo(
    () => (nearestExpiry ? atmIv(live.greeks[nearestExpiry]?.strikes, niftyLtp) : null),
    [live.greeks, nearestExpiry, niftyLtp],
  );
  const firstToSettle = useMemo(
    () => firstSold(sold.filter((leg) => leg.expiry === nearestExpiry), niftyLtp),
    [sold, nearestExpiry, niftyLtp],
  );
  const stdDev = useMemo(
    () =>
      nearestExpiry
        ? standardDeviation({
            expiry: nearestExpiry,
            ltp: niftyLtp,
            atm,
            now,
            first: firstToSettle,
            breakeven: simulation?.breakeven ?? null,
          })
        : null,
    [nearestExpiry, niftyLtp, atm, now, firstToSettle, simulation],
  );

  // Net delta of every position, whatever the filter
  const net = useMemo(() => {
    if (!deltas) return null;
    const entries = deltas.filter(Boolean);
    return {
      qty: sumOf(entries, 'qty'),
      lots: sumOf(entries, 'lots'),
      pnl: sumOf(entries, 'pnl'),
      expiryPnl: expiry.pnl,
      missingExpiry: expiry.missing,
      // The booked P&L added to the expiry P&L, max profit below / above the LTP and breakeven: they say so
      withBooked: addedBooked !== null,
      breakeven: simulation?.breakeven ?? null,
      aroundLtp,
      first,
      distance,
      spot: niftyLtp,
      nearestExpiry,
      expiries: expiries.length,
      hasPrices: Boolean(prices),
      missing: entries.filter((entry) => entry.loaded && entry.qty === null).length,
      missingPnl: prices ? entries.filter((entry) => entry.priced && entry.pnl === null).length : 0,
      buys: entries.filter((entry) => entry.buy).length,
      sells: entries.filter((entry) => !entry.buy).length,
    };
  }, [deltas, prices, expiry, addedBooked, simulation, aroundLtp, first, distance, niftyLtp, nearestExpiry, expiries]);
  // The oldest of the expiries' updates
  const updatedAt = expiries.map((expiry) => live.greeks[expiry]?.fetchedAt).filter(Boolean).sort()[0];

  function flipSide(n) {
    setFlips((prev) => {
      const rows = new Set(prev.key === flipKey ? prev.rows : NO_FLIPS);
      if (!rows.delete(n)) rows.add(n);
      return { key: flipKey, rows };
    });
  }

  // Search matches the raw value and the formatted one ("1234.5" and "1,234.50")
  const searchText = useMemo(
    () =>
      rows.map((row) =>
        row
          .map((value, i) => (isEmpty(value) ? '' : `${value} ${formatCell(value, columns[i])}`))
          .join(' ')
          .toLowerCase(),
      ),
    [rows, columns],
  );

  const visible = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = rows.map((row, i) => ({ row, n: i + 1 }));
    if (terms.length) list = list.filter(({ n }) => terms.every((term) => searchText[n - 1].includes(term)));

    if (sort) {
      const { index, dir } = sort;
      const factor = dir === 'asc' ? 1 : -1;
      const numeric = columns[index].type === 'number';
      list = [...list].sort((a, b) => {
        const x = valueAt(rows, deltas, a.n, index);
        const y = valueAt(rows, deltas, b.n, index);
        // Blanks always go last, whatever the direction
        if (isEmpty(x) || isEmpty(y)) return isEmpty(x) === isEmpty(y) ? 0 : isEmpty(x) ? 1 : -1;
        return factor * (numeric ? x - y : collator.compare(x, y));
      });
    }
    return list;
  }, [rows, columns, deltas, query, sort, searchText]);

  const totals = useMemo(
    () =>
      columns.map((column, i) =>
        summable[i] ? visible.reduce((sum, { n }) => sum + (valueAt(rows, deltas, n, i) ?? 0), 0) : null,
      ),
    [columns, summable, visible, rows, deltas],
  );
  const visibleDeltas = useMemo(
    () => (deltas ? visible.map(({ n }) => deltas[n - 1]).filter(Boolean) : []),
    [deltas, visible],
  );
  const showTotals = (summable.some(Boolean) || Boolean(deltas)) && visible.length > 0;

  function toggleSort(index) {
    setSort((prev) => {
      if (!prev || prev.index !== index) return { index, dir: 'asc' };
      return prev.dir === 'asc' ? { index, dir: 'desc' } : null;
    });
  }

  function exportCsv() {
    if (!deltas) {
      downloadFile(`${exportName}.csv`, toCsv(columns, visible.map(({ row }) => row)));
      return;
    }
    // Same order and values as the table: side and live columns first, live prices and P&L in place
    const csvRows = visible.map(({ row, n }) => {
      const entry = deltas[n - 1];
      return [
        entry ? (entry.buy ? 'BUY' : 'SELL') : '',
        ...liveColumns.map((c) => entry?.[c.key] ?? null),
        ...row.map((_, i) => valueAt(rows, deltas, n, i)),
      ];
    });
    downloadFile(`${exportName}.csv`, toCsv([SIDE_COLUMN, ...liveColumns, ...columns], csvRows));
  }

  // A picture of the table as pasted: its columns in their order, every row in pasted order (whatever the filter
  // and sort), the cell colours, and the live LTP / P&L in place, then a Total row for No. Lot and P&L only.
  // No side or delta columns. The lots summary and the NIFTY 50 table go below it, side by side.
  async function exportJpeg() {
    const header = columns.map((column, i) => ({
      text: column.label,
      numeric: column.type === 'number',
      fill: headerFills?.[i] ?? null,
    }));
    const body = rows.map((row, r) =>
      row.map((_, i) => {
        const { text, numeric, sign } = pastedCell(deltas?.[r], row, i, columns[i], colored[i]);
        return { text, numeric, sign, fill: fills?.[r][i] ?? null };
      }),
    );
    // Sum of the values as shown (live P&L where there is one, else the pasted value); blank if the column is empty
    const totalled = columns.map(isSnapshotTotal);
    const footer = totalled.some(Boolean)
      ? columns.map((column, i) => {
          if (!totalled[i]) return { text: i === 0 ? 'Total' : '', numeric: false, fill: null };
          const values = rows.map((_, r) => valueAt(rows, deltas, r + 1, i)).filter((value) => !isEmpty(value));
          // Shown to the paise like the live cells it adds up
          const format = rows.some((_, r) => deltas?.[r]?.overrides[i] !== undefined) ? liveFormat(column) : column;
          const total = values.length ? roundTo(values.reduce((sum, value) => sum + value, 0), format.decimals) : null;
          return {
            text: total === null ? '' : formatCell(total, format),
            numeric: true,
            sign: colored[i] ? signClass(total) : '',
            fill: null,
          };
        })
      : null;
    // Below it: the lots summary, as on screen, and NIFTY 50 at the time of the snapshot
    const below = [];
    if (lotCounts) {
      const [sell, buy, total] = lotsRows(lotCounts);
      const line = (row) => [
        { text: row.label, bold: true },
        ...[row.CE, row.PE, row.total].map((value, k) => ({
          text: formatLots(lotCounts, value),
          numeric: true,
          bold: k === 2,
        })),
      ];
      below.push({
        header: ['Lots', 'CE', 'PE', 'Total'].map((text, k) => ({ text, numeric: k > 0 })),
        rows: [line(sell), line(buy)],
        footer: line(total),
      });
    }
    if (pointCounts) {
      const [ce, pe, total] = pointsRows(pointCounts);
      const line = (row) => [
        { text: row.label, bold: true },
        ...[row.sell, row.buy, row.total].map((value, k) => ({
          text: formatPoints(pointCounts, value),
          numeric: true,
          bold: k === 2,
        })),
      ];
      below.push({
        header: ['Points', 'SELL', 'BUY', 'Total'].map((text, k) => ({ text, numeric: k > 0 })),
        rows: [line(ce), line(pe)],
        footer: line(total),
      });
    }
    // Both units, whichever the screen shows
    if (moneyness) {
      for (const { key } of MONEYNESS_UNITS) {
        const sums = moneyness[key];
        const [ce, pe, total] = moneynessRows(sums);
        const line = (row) => [
          { text: row.label, bold: true },
          ...[row.time, row.intrinsic, row.total].map((value, k) => ({
            text: formatMoneyness(sums, value),
            numeric: true,
            bold: k === 2,
          })),
        ];
        below.push({
          header: [`Moneyness (${key})`, 'Time Value', 'Intrinsic Value', 'Total'].map((text, k) => ({
            text,
            numeric: k > 0,
          })),
          rows: [line(ce), line(pe)],
          footer: line(total),
        });
      }
    }
    // The standard deviation and the probabilities on the expiry, worked out at the time of the snapshot
    if (stdDev) {
      const state = standardDeviation({ ...stdDev, now: Date.now() });
      const sd = sdTable(state);
      below.push({
        header: [`Std Deviation\n${sd.basis}`, 'Points', 'Lower', 'Upper', 'Probability'].map((text, k) => ({
          text,
          numeric: k > 0,
        })),
        rows: sd.rows.map((row) => [
          { text: row.label, bold: true },
          ...[row.points, row.lower, row.upper, row.probability].map((text, k) => ({ text, numeric: true, bold: k === 3 })),
        ]),
      });
      const odds = probabilityTable(state);
      below.push({
        header: [odds.heading, 'NIFTY', 'SD away', 'Probability'].map((text, k) => ({ text, numeric: k > 0 })),
        rows: odds.rows.map((row) => [
          { text: row.label, bold: true },
          { text: row.level },
          { text: row.sds, numeric: true },
          { text: row.probability, numeric: true, bold: true },
        ]),
      });
    }
    below.push({
      rows: niftyRows(nifty, { sold, bought, distance: showDistance }).map(([label, value]) => [
        { text: label, bold: true },
        { text: value },
      ]),
    });
    const layout = [[{ header, rows: body, footer }], below];
    // The decayed sells at the slider's %, on a line of their own (too wide to sit beside the summaries)
    if (decay) {
      const cellsOf = (label, cells, bold = false) => [
        { text: label, bold: true },
        ...cells.map((cell) => ({ text: cell.text, numeric: true, sign: cell.sign, bold })),
      ];
      const decayRows = decay.rows.length
        ? decay.rows.map((row) => cellsOf(optionText(row), decayCells(row, lotSizes === null)))
        : [cellsOf('None', DECAY_COLUMNS.map(() => ({ text: '', sign: '' })))];
      layout.push([
        {
          header: [`SELL decayed > ${decayThreshold}%`, ...DECAY_COLUMNS.map((column) => column.label)].map(
            (text, k) => ({ text, numeric: k > 0 }),
          ),
          rows: decayRows,
          footer: cellsOf('Total', decayTotalCells(decay)),
        },
      ]);
    }
    downloadFile(`${exportName}.jpeg`, await tableSnapshot(layout), 'image/jpeg');
  }

  const countLabel =
    visible.length === rows.length
      ? `${rows.length} row${rows.length === 1 ? '' : 's'} · ${columns.length} column${columns.length === 1 ? '' : 's'}`
      : `${visible.length} of ${rows.length} rows`;

  return (
    <div className="table-card">
      <div className="toolbar">
        <div className="toolbar-info">
          <strong className="toolbar-title" title={title}>{title}</strong>
          <span className="toolbar-count">{countLabel}</span>
        </div>
        <div className="toolbar-actions">
          <input
            type="search"
            className="search"
            placeholder="Filter rows…"
            aria-label="Filter rows"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="button" className="btn" onClick={exportCsv} disabled={!visible.length}>
            Export CSV
          </button>
          <button
            type="button"
            className="btn"
            onClick={exportJpeg}
            title="Picture of the pasted table with the live LTP filled in"
          >
            Export JPEG
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClear}>
            Clear
          </button>
        </div>
      </div>

      {net && (
        <DeltaSummary
          net={net}
          live={live}
          updatedAt={updatedAt}
          margin={margin}
          topOi={topOi}
          showDistance={showDistance}
          onShowDistance={setShowDistance}
        />
      )}
      {net && booked && (
        <BookedPnl
          booked={booked}
          expiry={nearestExpiry}
          livePnl={net.pnl}
          hasPrices={net.hasPrices}
          manual={manualBooked}
          onManual={setManualBooked}
          added={addBooked}
          onAdded={setAddBooked}
        />
      )}
      {net && <MarginDetails margin={margin} />}
      {lotCounts && (
        <section className="lots-summary" aria-label="Lots and points by side and option type">
          <LotsTable lots={lotCounts} />
          {pointCounts && <PointsTable points={pointCounts} />}
          {moneyness && (
            <MoneynessTable sums={moneyness[moneynessUnit]} unit={moneynessUnit} onUnit={setMoneynessUnit} />
          )}
          {stdDev && <StdDevTable state={stdDev} />}
          <LotsNote lots={lotCounts} />
          {pointCounts && <PointsNote points={pointCounts} />}
          {moneyness && <MoneynessNote sums={moneyness[moneynessUnit]} unit={moneynessUnit} />}
        </section>
      )}
      {decay && (
        <DecayedSells
          decay={decay}
          threshold={decayThreshold}
          onThreshold={setDecayThreshold}
          lotSizesPending={lotSizes === null}
        />
      )}
      {simulation && <PnlSimulator simulation={simulation} ltp={niftyLtp} around={aroundLtp} />}

      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th className="col-index" scope="col">#</th>
              {/* Live columns come first so they stay in view on wide sheets */}
              {deltas && (
                <>
                  <th scope="col" className="col-live">{SIDE_COLUMN.label}</th>
                  {liveColumns.map((column, k) => (
                    <th
                      key={column.key}
                      scope="col"
                      className={k === liveColumns.length - 1 ? 'num col-live live-end' : 'num col-live'}
                    >
                      {column.label}
                    </th>
                  ))}
                </>
              )}
              {columns.map((column, i) => {
                const dir = sort?.index === i ? sort.dir : null;
                return (
                  <th
                    key={column.label}
                    scope="col"
                    className={column.type === 'number' ? 'num' : undefined}
                    aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  >
                    <button type="button" className="sort-btn" onClick={() => toggleSort(i)}>
                      <span>{column.label}</span>
                      <SortIcon dir={dir} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map(({ row, n }) => (
              <tr key={n}>
                <td className="col-index">{n}</td>
                {deltas && <LiveCells entry={deltas[n - 1]} columns={liveColumns} onFlip={() => flipSide(n)} />}
                {row.map((pasted, i) => {
                  const { numeric, sign, isLtp, text } = pastedCell(deltas?.[n - 1], row, i, columns[i], colored[i]);
                  const className = `${numeric ? `num ${sign}` : 'text'}${isLtp ? ' is-live-ltp' : ''}`;
                  const fill = fills?.[n - 1][i];
                  return (
                    <td
                      key={columns[i].label}
                      className={className.trim()}
                      style={fill ? fillStyle(fill, sign) : undefined}
                      title={isLtp ? `Live LTP${isEmpty(pasted) ? '' : ` · pasted ${formatCell(pasted, columns[i])}`}` : undefined}
                    >
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {showTotals && (
            <tfoot>
              <tr>
                <th className="col-index" scope="row">Total</th>
                {deltas && (
                  <>
                    <td />
                    {liveColumns.map((column, k) => {
                      // A row's option delta doesn't add up; its quantity, lots and P&L do
                      const total = column.key === 'delta' ? null : sumOf(visibleDeltas, column.key);
                      const sign = column.key === 'pnl' && total !== null ? signClass(roundTo(total, column.decimals)) : '';
                      return (
                        <td
                          key={column.key}
                          className={['num', sign, k === liveColumns.length - 1 && 'live-end'].filter(Boolean).join(' ')}
                        >
                          {total === null ? '' : formatCell(total, column)}
                        </td>
                      );
                    })}
                  </>
                )}
                {columns.map((column, i) => {
                  const total = totals[i];
                  if (total === null) return <td key={column.label} />;
                  const rounded = roundTo(total, column.decimals);
                  return (
                    <td key={column.label} className={`num ${colored[i] ? signClass(rounded) : ''}`.trim()}>
                      {formatCell(rounded, column)}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
        {visible.length === 0 && <p className="empty">No rows match “{query.trim()}”.</p>}
      </div>
    </div>
  );
}
