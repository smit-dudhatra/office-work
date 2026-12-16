import { useCallback, useMemo, useState } from 'react';
import { formatCell } from '../lib/columns.js';
import { NEAR_PCT, dailyStatusText, isNear } from '../lib/daily.js';
import {
  EMA_PERIODS,
  GROUP_BY_KEY,
  LEVEL_GROUPS,
  NEAR_52W_PCT,
  candleLevels,
  pctFrom,
  rangeColor,
  rangePct,
  spreadLabels,
} from '../lib/candleLevels.js';
import { expiryLabel } from '../lib/positions.js';
import { SD_MULTIPLES } from '../lib/stdDev.js';

const TWO_DECIMALS = { type: 'number', decimals: 2 };
const OPEN_KEY = 'daily-candle-open';
const EMA_KEY = 'daily-candle-emas'; // the EMAs switched on, e.g. "5,21"
const SD_KEY = 'daily-candle-sd'; // the SD multiples switched on, e.g. "1"
const OI_KEY = 'daily-candle-oi'; // "false" while the OI strikes are switched off
const PD_KEY = 'daily-candle-pd'; // "false" while the previous day's high and low are switched off
const GR_KEY = 'daily-candle-gr'; // "false" while the last green day's low and last red day's high are switched off
const BAND = 7; // px, the width of an OI strike's band
const HEIGHT = 400;
const PAD = 16; // px above the top of the price scale and below its bottom
const ROOM = 0.04; // the price scale reaches this share of its range past the highest and lowest values
const EDGE = 10; // label centres stay this far inside the chart
const LABEL_GAP = 20; // between label centres
const LEADER = 22; // room between a line's end and its label
const LINE_START = 4;
const BODY = 22; // candle body width
const PILL_PAD = 8; // LTP tag, each side
const TEXT_GAP = 6; // between a label's name, value and %
const BADGE_PAD = 6; // either side of a badged %
const MIN_WIDTH = 300;

const price = (value) => formatCell(value, TWO_DECIMALS);
const signed = (pct) => `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(2)}%`;

/** Whether a switch stored under `key` is on: on until switched off. */
function readOn(key) {
  try {
    return localStorage.getItem(key) !== 'false';
  } catch {
    return true;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered in a private window; it still switches
  }
}

/** The items of `all` switched on, stored under `key` (e.g. "5,21"): all of them until the viewer changes it. */
function readPicked(key, all) {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) return all;
    return all.filter((item) => stored.split(',').includes(String(item)));
  } catch {
    return all;
  }
}

let measureContext = null;
/** Width in px of `text` at 12px in the page's font. */
function textWidth(text, weight = 400) {
  measureContext ??= document.createElement('canvas').getContext('2d');
  measureContext.font = `${weight} 12px ${getComputedStyle(document.body).fontFamily}`;
  return measureContext.measureText(text).width;
}

/** The width of the element the returned ref is on, kept up to date. */
function useWidth() {
  const [width, setWidth] = useState(0);
  const ref = useCallback((element) => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * The badge on a line's %: up (green) when it holds today's high and that is within `nearPct` % of the LTP, down
 * (red) for today's low likewise, else null.
 */
function badgeOf(line, ltp, nearPct) {
  if (!isNear(pctFrom(ltp, line.value), nearPct)) return null;
  if (line.parts.some((part) => part.key === 'todayHigh')) return 'up';
  if (line.parts.some((part) => part.key === 'todayLow')) return 'down';
  return null;
}

/** Everything the chart draws, in px, for `lines` (from candleLevels) at `width`. */
function layout(daily, lines, width, closeName, nearPct) {
  const { ltp, today } = daily;
  const ltpText = `${closeName} ${price(ltp)}`;
  const ltpWidth = textWidth(ltpText, 650) + 2 * PILL_PAD;
  // Each label: its name and value, then its % (a badge keeps its % even when the others drop theirs)
  const measured = lines.map((line) => {
    const badge = badgeOf(line, ltp, nearPct);
    const pct = signed(pctFrom(ltp, line.value));
    return {
      key: line.key,
      badge,
      pct,
      head: textWidth(line.parts.map((part) => part.name).join(' · ')) + TEXT_GAP + textWidth(price(line.value), 650),
      pctWidth: textWidth(pct, badge ? 650 : 400),
    };
  });
  const labelsFor = (withPct) =>
    Object.fromEntries(
      measured.map(({ key, badge, pct, head, pctWidth }) => {
        const showPct = withPct || badge !== null;
        const pad = badge ? BADGE_PAD : 0;
        return [
          key,
          {
            badge,
            pct: showPct ? pct : null,
            pctOffset: head + TEXT_GAP + pad, // from the label's start
            pctWidth,
            width: head + (showPct ? TEXT_GAP + pctWidth + 2 * pad : 0) + 2,
          },
        ];
      }),
    );
  const columnOf = (labels) => Math.max(ltpWidth, ...Object.values(labels).map((label) => label.width));
  // The % comes off the labels when they would take more than half the chart
  let labels = labelsFor(true);
  if (columnOf(labels) > width * 0.5) labels = labelsFor(false);
  const labelColumn = columnOf(labels);
  const labelX = width - labelColumn - 2;
  const lineEnd = Math.max(LINE_START + 60, labelX - LEADER);
  const candleX = LINE_START + Math.max(BODY, (lineEnd - LINE_START) * 0.4);

  // Price scale: every line, today's candle and the LTP fit, with some room above and below
  const values = [ltp, ...lines.map((line) => line.value), ...(today ? [today.high, today.low] : [])];
  const high = Math.max(...values);
  const low = Math.min(...values);
  const range = high - low || ltp * 0.002;
  const top = high + range * ROOM;
  const bottom = low - range * ROOM;
  const y = (value) => PAD + ((top - value) / (top - bottom)) * (HEIGHT - 2 * PAD);

  // Labels highest first, the LTP tag among them
  const items = [...lines.map((line) => ({ key: line.key, y: y(line.value) })), { key: 'ltp', y: y(ltp) }].sort(
    (a, b) => a.y - b.y,
  );
  const placed = spreadLabels(
    items.map((item) => item.y),
    LABEL_GAP,
    EDGE,
    HEIGHT - EDGE,
  );
  const labelY = Object.fromEntries(items.map((item, i) => [item.key, placed[i]]));

  return { y, labelX, lineEnd, candleX, labelY, labels, ltpText, ltpWidth };
}

/** "150.25 pts (0.62%) above the LTP" */
function distanceText(ltp, value) {
  const diff = value - ltp;
  if (Math.abs(diff) < 0.005) return 'at the LTP';
  return `${price(Math.abs(diff))} pts (${Math.abs(pctFrom(ltp, value)).toFixed(2)}%) ${diff > 0 ? 'above' : 'below'} the LTP`;
}

function LineKey({ group }) {
  return (
    <svg className={`candle-key tone-${group.tone}`} width="24" height="10" aria-hidden="true">
      {group.band && <line className="candle-band" x1="1" x2="23" y1="5" y2="5" style={{ strokeWidth: BAND }} />}
      <line x1="1" x2="23" y1="5" y2="5" strokeDasharray={group.dash ?? undefined} />
    </svg>
  );
}

/**
 * Today's range as a battery, as tall as the chart: empty at today's low (0%), half full at its midpoint (50%), full
 * at its high (100%), filled to where the LTP sits (`pct`, from rangePct) and coloured from red (0%) through yellow
 * to green (100%). The % is written on it, so the colour is never the only cue.
 */
function RangeBattery({ pct, closeName, ltp, isActive, handlers }) {
  const shown = Math.round(pct);
  return (
    <div
      className={`candle-battery${isActive ? ' is-active' : ''}`}
      style={{ height: HEIGHT }}
      tabIndex={0}
      role="meter"
      aria-label="LTP in today's range"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      aria-valuetext={`${shown}% of today's range, ${closeName} ${price(ltp)}`}
      {...handlers}
    >
      <span className="candle-battery-cap" aria-hidden="true" />
      <span className="candle-battery-shell" aria-hidden="true">
        <span
          className="candle-battery-fill"
          style={{ height: `calc((100% - 6px) * ${pct / 100})`, background: rangeColor(pct) }}
        />
        <span className="candle-battery-pct">{shown}%</span>
      </span>
      <span className="candle-battery-name" aria-hidden="true">
        Day range
      </span>
    </div>
  );
}

/**
 * NIFTY 50's candle for today (open, high, low and the LTP as the close), live, with the levels of the daily analysis
 * drawn across it: today's open / high / low, this week's high / low, the previous day's close and high / low (the
 * high and low switched on or off here), the previous week's high / low / close, the low of the last green day and
 * the high of the last red day (switched on or off together here), the 5 / 21 / 252 EMAs (each switched
 * on or off here), the LTP ± 1 SD and ± 2 SD to the expiry (each switched on or off here), the 52-week high / low
 * when the LTP is within 1% of them, and the strikes with the most OI: CE as resistance R1–R3, PE as support S1–S3
 * (switched on or off here). Today High's % is a green badge and Today Low's a red one while within `nearPct` % of the
 * LTP (the NearThreshold slider). Left of the chart, a battery shows where the LTP sits in today's range (low 0%,
 * high 100%). `live` comes from useLiveDaily, `oi` from useLiveOi (null until the first update),
 * `sd` from standardDeviation() (null while there is no expiry for it).
 */
export default function DailyCandle({ live, oi, sd = null, nearPct = NEAR_PCT }) {
  const { daily } = live;
  const [open, setOpen] = useState(() => readOn(OPEN_KEY));
  const [emas, setEmas] = useState(() => readPicked(EMA_KEY, EMA_PERIODS));
  const [sds, setSds] = useState(() => readPicked(SD_KEY, SD_MULTIPLES));
  const [showOi, setShowOi] = useState(() => readOn(OI_KEY));
  const [showPd, setShowPd] = useState(() => readOn(PD_KEY));
  const [showGr, setShowGr] = useState(() => readOn(GR_KEY));
  const [active, setActive] = useState(null); // key of the line pointed at or focused
  const [chartRef, measured] = useWidth();
  const width = Math.max(MIN_WIDTH, measured);
  const closeName = live.status === 'closed' ? 'Close' : 'LTP';

  /** Switches the setting `setOn` holds on or off, remembered under `key`. */
  function toggleOn(setOn, key) {
    setOn((prev) => {
      store(key, String(!prev));
      return !prev;
    });
  }

  /** Switches `item` of `all` on or off in the list `setPicked` holds, remembered under `key`. */
  function togglePicked(setPicked, key, all, item) {
    setPicked((prev) => {
      const next = all.filter((p) => (p === item ? !prev.includes(p) : prev.includes(p)));
      store(key, next.join(','));
      return next;
    });
  }

  const levels = useMemo(
    () =>
      daily
        ? candleLevels(daily, {
            emaPeriods: emas,
            greenRed: showGr,
            oi: showOi ? oi : null,
            prevDayRange: showPd,
            sd,
            sdMultiples: sds,
          })
        : null,
    [daily, emas, showGr, showOi, oi, showPd, sd, sds],
  );
  const oiWaiting = showOi && !(oi?.CE.length || oi?.PE.length);
  // Why the SD lines switched on aren't drawn, or null when they are
  let sdNote = null;
  if (sds.length && !sd) sdNote = 'waiting for the nearest expiry (from the Top 3 OI card).';
  else if (sds.length && sd.waiting) sdNote = `waiting for the ATM IV of the ${expiryLabel(sd.expiry)} expiry.`;
  else if (sds.length && sd.expired) sdNote = `the ${expiryLabel(sd.expiry)} expiry has closed.`;
  const chart = useMemo(
    () => (daily && levels && measured ? layout(daily, levels.lines, width, closeName, nearPct) : null),
    [daily, levels, measured, width, closeName, nearPct],
  );

  const today = daily?.today;
  // Green when the close (the LTP) is above the open, red below it, grey when level. Before today's candle, the LTP
  // tag goes by the previous day's close instead.
  const tone = (close, from) => (close > from ? 'up' : close < from ? 'down' : 'flat');
  const candleTone = today ? tone(daily.ltp, today.open) : daily?.prevDay ? tone(daily.ltp, daily.prevDay.close) : 'flat';
  // Today's body, top and bottom (px), at least 2px tall
  const body = chart && today && {
    top: chart.y(Math.max(today.open, daily.ltp)),
    height: Math.max(2, Math.abs(chart.y(today.open) - chart.y(daily.ltp))),
  };
  const activeLine = levels?.lines.find((line) => line.key === active) ?? null;
  const batteryPct = rangePct(today, daily?.ltp);
  const batteryActive = active === 'battery' && batteryPct !== null;
  const groupsShown = levels ? LEVEL_GROUPS.filter((group) => levels.lines.some((line) => line.group === group.key)) : [];

  const point = (key) => ({
    onPointerEnter: () => setActive(key),
    onPointerLeave: () => setActive((prev) => (prev === key ? null : prev)),
    onFocus: () => setActive(key),
    onBlur: () => setActive((prev) => (prev === key ? null : prev)),
    onClick: () => setActive(key),
  });

  return (
    <section className="table-card candle-card" aria-label="NIFTY 50 daily candle with levels">
      <div className="daily-head">
        <div className="daily-title">
          <strong>NIFTY 50</strong>
          <span className="toolbar-count">Daily candle</span>
        </div>
        {today && (
          <div className="candle-ohlc" aria-label="Today's open, high, low and close">
            <span>
              O <b>{price(today.open)}</b>
            </span>
            <span>
              H <b>{price(today.high)}</b>
            </span>
            <span>
              L <b>{price(today.low)}</b>
            </span>
            <span>
              C <b className={{ up: 'pos', down: 'neg', flat: undefined }[candleTone]}>{price(daily.ltp)}</b>
            </span>
          </div>
        )}
        <div className="delta-status" role="status">
          <span className={`status-dot is-${live.status}`} aria-hidden="true" />
          <span>{dailyStatusText(live)}</span>
        </div>
        <button type="button" className="btn btn-ghost btn-small daily-toggle" aria-expanded={open} onClick={() => toggleOn(setOpen, OPEN_KEY)}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>

      {open && daily && (
        <div className="candle-body">
          <div className="candle-controls">
            <ul className="candle-legend" aria-label="Line styles">
              {groupsShown.map((group) => (
                <li key={group.key}>
                  <LineKey group={group} />
                  {group.label}
                </li>
              ))}
            </ul>
            <span className="candle-ema-toggle">
              EMA
              <span className="unit-toggle" role="group" aria-label="EMA lines shown">
                {EMA_PERIODS.map((period) => (
                  <button
                    key={period}
                    type="button"
                    aria-pressed={emas.includes(period)}
                    title={`${emas.includes(period) ? 'Hide' : 'Show'} the ${period} EMA line`}
                    onClick={() => togglePicked(setEmas, EMA_KEY, EMA_PERIODS, period)}
                  >
                    {period}
                  </button>
                ))}
              </span>
              <span className="candle-toggle-label">SD</span>
              <span className="unit-toggle" role="group" aria-label="SD lines shown">
                {SD_MULTIPLES.map((multiple) => (
                  <button
                    key={multiple}
                    type="button"
                    aria-pressed={sds.includes(multiple)}
                    title={`${sds.includes(multiple) ? 'Hide' : 'Show'} the +${multiple} SD and −${multiple} SD lines: the LTP ± ${multiple} SD to the expiry, from its ATM IV`}
                    onClick={() => togglePicked(setSds, SD_KEY, SD_MULTIPLES, multiple)}
                  >
                    {multiple}
                  </button>
                ))}
              </span>
              <span className="unit-toggle" role="group" aria-label="Previous day's high and low shown">
                <button
                  type="button"
                  aria-pressed={showPd}
                  title={`${showPd ? 'Hide' : 'Show'} the previous day's high and low lines`}
                  onClick={() => toggleOn(setShowPd, PD_KEY)}
                >
                  PD
                </button>
              </span>
              <span className="unit-toggle" role="group" aria-label="Last green low and last red high shown">
                <button
                  type="button"
                  aria-pressed={showGr}
                  title={`${showGr ? 'Hide' : 'Show'} the last green day's low and the last red day's high (today not counted)`}
                  onClick={() => toggleOn(setShowGr, GR_KEY)}
                >
                  G/R
                </button>
              </span>
              <span className="unit-toggle" role="group" aria-label="OI strikes shown">
                <button
                  type="button"
                  aria-pressed={showOi}
                  title={`${showOi ? 'Hide' : 'Show'} the strikes with the most OI: CE as resistance R1–R3, PE as support S1–S3`}
                  onClick={() => toggleOn(setShowOi, OI_KEY)}
                >
                  OI
                </button>
              </span>
            </span>
          </div>

          <div className="candle-plot">
            {batteryPct !== null && (
              <RangeBattery
                pct={batteryPct}
                closeName={closeName}
                ltp={daily.ltp}
                isActive={batteryActive}
                handlers={point('battery')}
              />
            )}
            <div className="candle-chart" ref={chartRef}>
              {chart && (
                <svg
                  width={width}
                  height={HEIGHT}
                  role="group"
                  aria-label={`Today's NIFTY 50 candle and ${levels.lines.length} levels`}
                  className={activeLine ? 'has-active' : undefined}
                >
                  {/* The LTP across the chart, under the levels */}
                  <line
                    className={`candle-ltp-line is-${candleTone}`}
                    x1={LINE_START}
                    x2={chart.lineEnd}
                    y1={chart.y(daily.ltp)}
                    y2={chart.y(daily.ltp)}
                  />

                  {levels.lines.map((line) => {
                    const group = GROUP_BY_KEY[line.group];
                    const lineY = chart.y(line.value);
                    const textY = chart.labelY[line.key];
                    const label = chart.labels[line.key];
                    const name = line.parts.map((part) => part.name).join(' · ');
                    const isActive = active === line.key;
                    return (
                      <g
                        key={line.key}
                        className={`candle-level tone-${group.tone}${isActive ? ' is-active' : ''}`}
                        tabIndex={0}
                        aria-label={`${name} ${price(line.value)}, ${distanceText(daily.ltp, line.value)}`}
                        {...point(line.key)}
                      >
                        {group.band && (
                          <line
                            className="candle-band"
                            x1={LINE_START}
                            x2={chart.lineEnd}
                            y1={lineY}
                            y2={lineY}
                            strokeWidth={BAND}
                          />
                        )}
                        <line
                          className="candle-level-line"
                          x1={LINE_START}
                          x2={chart.lineEnd}
                          y1={lineY}
                          y2={lineY}
                          strokeDasharray={group.dash ?? undefined}
                          strokeLinecap={group.cap}
                        />
                        <polyline
                          className="candle-leader"
                          points={`${chart.lineEnd},${lineY} ${chart.lineEnd + 6},${lineY} ${chart.labelX - 6},${textY} ${chart.labelX - 3},${textY}`}
                        />
                        <text x={chart.labelX} y={textY} dominantBaseline="central">
                          <tspan className="candle-level-name">{name}</tspan>
                          <tspan className="candle-level-value" dx={TEXT_GAP}>
                            {price(line.value)}
                          </tspan>
                        </text>
                        {label.pct && (
                          <g className={`candle-level-pct${label.badge ? ` is-badge is-${label.badge}` : ''}`}>
                            {label.badge && (
                              <rect
                                x={chart.labelX + label.pctOffset - BADGE_PAD}
                                y={textY - 8}
                                width={label.pctWidth + 2 * BADGE_PAD}
                                height={16}
                                rx={8}
                              />
                            )}
                            <text x={chart.labelX + label.pctOffset} y={textY} dominantBaseline="central">
                              {label.pct}
                            </text>
                          </g>
                        )}
                        {/* Bigger than the marks, so a line is easy to point at */}
                        <line className="candle-hit" x1={LINE_START} x2={chart.lineEnd} y1={lineY} y2={lineY} />
                        <rect
                          className="candle-hit-box"
                          x={chart.labelX - 4}
                          y={textY - LABEL_GAP / 2}
                          width={width - chart.labelX + 4}
                          height={LABEL_GAP}
                        />
                      </g>
                    );
                  })}

                  {body && (
                    <g className={`candle-shape is-${candleTone}`} aria-hidden="true">
                      {/* A ring in the surface colour keeps the candle clear of the lines behind it */}
                      <line
                        className="candle-ring"
                        x1={chart.candleX}
                        x2={chart.candleX}
                        y1={chart.y(today.high)}
                        y2={chart.y(today.low)}
                        strokeWidth={6}
                      />
                      <rect
                        className="candle-ring"
                        x={chart.candleX - BODY / 2}
                        y={body.top}
                        width={BODY}
                        height={body.height}
                        strokeWidth={5}
                        rx={2}
                      />
                      {/* Wicks above and below the body, then the body filled green / red and outlined */}
                      <line
                        className="candle-wick"
                        x1={chart.candleX}
                        x2={chart.candleX}
                        y1={chart.y(today.high)}
                        y2={body.top}
                      />
                      <line
                        className="candle-wick"
                        x1={chart.candleX}
                        x2={chart.candleX}
                        y1={body.top + body.height}
                        y2={chart.y(today.low)}
                      />
                      <rect
                        className="candle-fill"
                        x={chart.candleX - BODY / 2}
                        y={body.top}
                        width={BODY}
                        height={body.height}
                        rx={2}
                      />
                    </g>
                  )}

                  {/* The LTP tag, the close while the market is shut */}
                  <g className={`candle-ltp is-${candleTone}`}>
                    <polyline
                      className="candle-ltp-leader"
                      points={`${chart.lineEnd},${chart.y(daily.ltp)} ${chart.lineEnd + 6},${chart.y(daily.ltp)} ${chart.labelX - 6},${chart.labelY.ltp} ${chart.labelX - 3},${chart.labelY.ltp}`}
                    />
                    <rect
                      x={chart.labelX - 2}
                      y={chart.labelY.ltp - 9}
                      width={chart.ltpWidth}
                      height={18}
                      rx={9}
                    />
                    <text x={chart.labelX - 2 + PILL_PAD} y={chart.labelY.ltp} dominantBaseline="central">
                      {chart.ltpText}
                    </text>
                  </g>
                </svg>
              )}
            </div>
          </div>

          <p className="candle-readout" aria-live="polite">
            {batteryActive ? (
              <>
                <b>{batteryPct.toFixed(1)}%</b> of today&apos;s range ({closeName} {price(daily.ltp)})
                <span className="candle-readout-gap">
                  {price(daily.ltp - today.low)} pts above Today Low {price(today.low)} (0%) ·{' '}
                  {price(today.high - daily.ltp)} pts below Today High {price(today.high)} (100%)
                </span>
              </>
            ) : activeLine ? (
              <>
                <b>{price(activeLine.value)}</b>{' '}
                {activeLine.parts.map((part) => `${part.name} (${part.detail})`).join(' · ')}
                <span className="candle-readout-gap">{distanceText(daily.ltp, activeLine.value)}</span>
              </>
            ) : (
              <span className="candle-muted">
                Point at a line, or tab to it, for its dates and distance from the LTP
                {batteryPct !== null && '; at the battery for where the LTP sits in today’s range'}.
              </span>
            )}
          </p>

          {(!today || oiWaiting || sdNote || levels.far.length > 0) && (
            <ul className="candle-notes">
              {!today && <li>Today&apos;s candle starts at 9:15 AM IST; until then only the levels and the LTP show.</li>}
              {oiWaiting && <li>OI levels: waiting for the open interest of the strikes (see the Top 3 OI card).</li>}
              {sdNote && <li>SD lines: {sdNote}</li>}
              {levels.far.map((level) => (
                <li key={level.key}>
                  {level.name} {price(level.value)} is {Math.abs(level.pct).toFixed(2)}%{' '}
                  {level.pct > 0 ? 'above' : 'below'} the LTP: drawn only within {NEAR_52W_PCT}%.
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
