/**
 * Live NIFTY PCR-by-strike chart on TradingView Lightweight Charts.
 *
 * Data arrives over Server-Sent Events from the Vite plugin in server/pcr-api.ts, which watches
 * the dated JSON written by angel_nifty_oi.py. Behaviour mirrors nifty_pcr_chart.py:
 *  - one line per strike; only points with pcrMin < PCR < pcrMax are drawn (others are gaps)
 *  - the latest ATM strike is drawn thicker; dots mark the strike that was ATM at each minute
 *  - the legend shows each strike's newest recorded PCR, flagged when outside the range
 */
import './style.css';
import {
    ColorType,
    CrosshairMode,
    LineSeries,
    LineStyle,
    createChart,
    type ISeriesApi,
    type LineData,
    type LineWidth,
    type MouseEventParams,
    type Time,
    type UTCTimestamp,
    type WhitespaceData,
} from 'lightweight-charts';
import type { DaysResponse, PcrPayload, Snapshot } from './pcr-types';

/** Lightweight Charts renders UTC; shifting by +5:30 makes the axis read IST wall-clock time. */
const IST_OFFSET_S = 5.5 * 3600;
/** NIFTY strike interval; colours are keyed to the strike itself so they never repaint. */
const STRIKE_STEP = 50;
const PALETTE_SIZE = 8;
const DEFAULT_PCR_MIN = 0.25;
const DEFAULT_PCR_MAX = 2.25;
const STORAGE_PREFIX = 'pcr-chart:';
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const PRICE_FORMAT = { type: 'price', precision: 2, minMove: 0.01 } as const;

type RangePreset = 15 | 30 | 60 | 'day';
type Point = LineData | WhitespaceData;

interface Theme {
    surface: string;
    textSecondary: string;
    grid: string;
    axis: string;
    crosshair: string;
    crosshairLabel: string;
    ink: string;
    series: string[];
}

// ---------------------------------------------------------------- storage (per-viewer conveniences)

function load(key: string): string | null {
    try {
        return localStorage.getItem(STORAGE_PREFIX + key);
    } catch {
        return null;
    }
}

function save(key: string, value: string): void {
    try {
        localStorage.setItem(STORAGE_PREFIX + key, value);
    } catch {
        // Storage unavailable (private window, blocked site data): settings just won't persist.
    }
}

// ---------------------------------------------------------------- elements

function el<T extends HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) {
        throw new Error(`Missing #${id}`);
    }
    return node as T;
}

const chartCard = el<HTMLElement>('chart-card');
const chartEl = el<HTMLDivElement>('chart');
const tooltip = el<HTMLDivElement>('tooltip');
const emptyEl = el<HTMLDivElement>('empty');
const legendList = el<HTMLUListElement>('legend-list');
const dateSelect = el<HTMLSelectElement>('date-select');
const pcrMinInput = el<HTMLInputElement>('pcr-min');
const pcrMaxInput = el<HTMLInputElement>('pcr-max');
const rangeButtons = el<HTMLDivElement>('range-buttons');
const liveButton = el<HTMLButtonElement>('live-toggle');
const atmDotsInput = el<HTMLInputElement>('atm-dots');
const themeButton = el<HTMLButtonElement>('theme-toggle');
const atmChip = el<HTMLSpanElement>('atm-chip');
const subtitle = el<HTMLParagraphElement>('subtitle');
const statusEl = el<HTMLElement>('status');

// ---------------------------------------------------------------- state

const state = {
    date: 'today',
    payload: null as PcrPayload | null,
    snapshots: [] as Snapshot[],
    pcrMin: DEFAULT_PCR_MIN,
    pcrMax: DEFAULT_PCR_MAX,
    hidden: new Set<number>(),
    highlighted: null as number | null,
    preset: 'day' as RangePreset | null,
    follow: true,
    atmDots: load('atmDots') !== '0',
    connection: 'connecting' as 'connecting' | 'open' | 'retrying',
};

{
    const savedMin = load('pcrMin');
    const savedMax = load('pcrMax');
    if (savedMin !== null && savedMax !== null) {
        const min = Number(savedMin);
        const max = Number(savedMax);
        if (Number.isFinite(min) && Number.isFinite(max) && min < max) {
            state.pcrMin = min;
            state.pcrMax = max;
        }
    }
}

/** Derived from the snapshots by rebuild(). */
let strikes: number[] = [];
let latestAtm: number | null = null;
let visiblePoints = 0;
let snapshotByTime = new Map<number, Snapshot>();
let dotSource: Array<{ time: UTCTimestamp; atm: number; pcr: number | null | undefined }> = [];
const seriesByStrike = new Map<number, ISeriesApi<'Line'>>();

// ---------------------------------------------------------------- formatting

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `shifted` is an IST-shifted timestamp, so UTC getters read IST. */
function clock(shifted: number, seconds: boolean): string {
    const d = new Date(shifted * 1000);
    const hm = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
    return seconds ? `${hm}:${pad2(d.getUTCSeconds())}` : hm;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-11-30 -> "Mon 30 Nov 2026" (or "Mon 30 Nov"). */
function formatDay(iso: string, withYear = true): string {
    const [year, month, day] = iso.split('-').map(Number);
    const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
    return `${weekday} ${pad2(day)} ${MONTHS[month - 1]}${withYear ? ` ${year}` : ''}`;
}

const formatPcr = (value: number): string => value.toFixed(2);
const rangeText = (): string => `${state.pcrMin} < PCR < ${state.pcrMax}`;

function inRange(pcr: number | null | undefined): pcr is number {
    return pcr !== null && pcr !== undefined && pcr > state.pcrMin && pcr < state.pcrMax;
}

function withAlpha(hex: string, alpha: number): string {
    const match = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!match) {
        return hex;
    }
    const n = parseInt(match[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

// ---------------------------------------------------------------- theme & colour

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function effectiveTheme(): 'light' | 'dark' {
    const stamped = document.documentElement.dataset.theme;
    if (stamped === 'light' || stamped === 'dark') {
        return stamped;
    }
    return darkQuery.matches ? 'dark' : 'light';
}

function readTheme(): Theme {
    const styles = getComputedStyle(document.documentElement);
    const v = (name: string): string => styles.getPropertyValue(name).trim();
    return {
        surface: v('--surface'),
        textSecondary: v('--text-secondary'),
        grid: v('--grid'),
        axis: v('--axis'),
        crosshair: v('--crosshair'),
        crosshairLabel: v('--crosshair-label'),
        ink: v('--ink'),
        series: Array.from({ length: PALETTE_SIZE }, (_, i) => v(`--series-${i + 1}`)),
    };
}

let theme = readTheme();

/**
 * Colour follows the strike, never its rank: slot = (strike / 50) mod 8, so neighbouring strikes
 * always get neighbouring (validated) palette slots. Strikes 8 steps apart share a hue, so every
 * other block of 8 is dashed — together colour + dash are unique across 16 strikes (800 points).
 */
function strikeStyle(strike: number): { color: string; dashed: boolean } {
    const step = Math.round(strike / STRIKE_STEP);
    const slot = ((step % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
    return { color: theme.series[slot], dashed: Math.floor(step / PALETTE_SIZE) % 2 !== 0 };
}

function makeKey(strike: number, atm: boolean): HTMLSpanElement {
    const { color, dashed } = strikeStyle(strike);
    const key = document.createElement('span');
    key.className = 'key';
    key.classList.toggle('dashed', dashed);
    key.classList.toggle('atm', atm);
    key.style.setProperty('--key', color);
    return key;
}

// ---------------------------------------------------------------- chart

const chart = createChart(chartEl, {
    autoSize: true,
    layout: { fontFamily: FONT, fontSize: 12 },
    rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.08 } },
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 3, lockVisibleTimeRangeOnResize: true },
    crosshair: { mode: CrosshairMode.Normal },
    localization: {
        timeFormatter: (time: Time) => clock(time as number, true),
        priceFormatter: (price: number) => formatPcr(price),
    },
});

/** Points-only series marking the strike that was ATM at each snapshot. */
const atmDotSeries = chart.addSeries(LineSeries, {
    lineVisible: false,
    pointMarkersVisible: true,
    pointMarkersRadius: 2,
    crosshairMarkerVisible: false,
    lastValueVisible: false,
    priceLineVisible: false,
    priceFormat: PRICE_FORMAT,
});

function applyChartTheme(): void {
    chart.applyOptions({
        layout: { background: { type: ColorType.Solid, color: theme.surface }, textColor: theme.textSecondary },
        grid: { vertLines: { visible: false }, horzLines: { color: theme.grid } },
        rightPriceScale: { borderColor: theme.axis },
        timeScale: { borderColor: theme.axis },
        crosshair: {
            vertLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshairLabel },
            horzLine: { color: theme.crosshair, labelBackgroundColor: theme.crosshairLabel },
        },
    });
}

/** Recompute everything from state.snapshots (new data or a changed PCR range). */
function rebuild(newDay: boolean): void {
    const snaps = state.snapshots;
    const times = snaps.map((snap) => (snap.t + IST_OFFSET_S) as UTCTimestamp);
    const lookups = snaps.map((snap) => new Map(snap.s));
    snapshotByTime = new Map(snaps.map((snap, i) => [times[i] as number, snap]));
    latestAtm = snaps.length ? snaps[snaps.length - 1].atm : null;

    const visible = new Set<number>();
    visiblePoints = 0;
    for (const lookup of lookups) {
        for (const [strike, pcr] of lookup) {
            if (inRange(pcr)) {
                visible.add(strike);
                visiblePoints += 1;
            }
        }
    }
    strikes = [...visible].sort((a, b) => a - b);

    for (const [strike, series] of seriesByStrike) {
        if (!visible.has(strike)) {
            chart.removeSeries(series);
            seriesByStrike.delete(strike);
        }
    }
    for (const strike of strikes) {
        let series = seriesByStrike.get(strike);
        if (!series) {
            series = chart.addSeries(LineSeries, {
                lineWidth: 2,
                priceLineVisible: false,
                lastValueVisible: false,
                crosshairMarkerRadius: 4,
                priceFormat: PRICE_FORMAT,
            });
            seriesByStrike.set(strike, series);
        }
        // Every series carries every timestamp (whitespace where filtered), so logical index i
        // is snapshot i for all of them and gaps stay gaps.
        series.setData(times.map((time, i): Point => {
            const pcr = lookups[i].get(strike);
            return inRange(pcr) ? { time, value: pcr } : { time };
        }));
    }
    dotSource = times.map((time, i) => ({ time, atm: snaps[i].atm, pcr: lookups[i].get(snaps[i].atm) }));

    updateDots();
    restyle();
    renderLegend();
    renderStatus();
    if (state.follow) {
        applyRange();
    } else if (newDay) {
        applyRange('day');
    }
}

function updateDots(): void {
    atmDotSeries.setData(dotSource.map(({ time, atm, pcr }): Point =>
        inRange(pcr) && !state.hidden.has(atm) ? { time, value: pcr } : { time }));
}

/** Colours, widths, visibility and draw order — cheap, safe to call on every hover. */
function restyle(): void {
    for (const [strike, series] of seriesByStrike) {
        const { color, dashed } = strikeStyle(strike);
        const dimmed = state.highlighted !== null && state.highlighted !== strike;
        series.applyOptions({
            color: dimmed ? withAlpha(color, 0.15) : color,
            lineWidth: (strike === latestAtm ? 3 : 2) as LineWidth,
            lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid,
            visible: !state.hidden.has(strike),
            lastValueVisible: strike === latestAtm,
        });
    }
    atmDotSeries.applyOptions({
        color: state.highlighted === null ? theme.ink : withAlpha(theme.ink, 0.2),
        visible: state.atmDots,
    });
    // Draw order: other strikes, then the highlighted (or current ATM) line, then the dots on top.
    const count = seriesByStrike.size + 1;
    atmDotSeries.setSeriesOrder(count - 1);
    const front = seriesByStrike.get(state.highlighted ?? latestAtm ?? Number.NaN);
    front?.setSeriesOrder(count - 2);
}

// ---------------------------------------------------------------- time range & follow

function applyRange(override?: RangePreset): void {
    const count = state.snapshots.length;
    if (!count) {
        return;
    }
    const timeScale = chart.timeScale();
    const preset = override ?? state.preset;
    if (preset === 'day') {
        timeScale.fitContent();
    } else if (preset === null) {
        timeScale.scrollToRealTime();
    } else {
        const cutoff = state.snapshots[count - 1].t - preset * 60;
        const first = Math.max(0, state.snapshots.findIndex((snap) => snap.t > cutoff));
        timeScale.setVisibleLogicalRange({ from: first - 0.5, to: count - 1 + 3 });
    }
}

function isLive(): boolean {
    return state.date === 'today';
}

function syncRangeControls(): void {
    for (const button of rangeButtons.querySelectorAll<HTMLButtonElement>('button[data-range]')) {
        button.setAttribute('aria-pressed', String(state.follow && button.dataset.range === String(state.preset)));
    }
    liveButton.disabled = !isLive();
    liveButton.setAttribute('aria-pressed', String(state.follow && isLive()));
    liveButton.title = isLive() ? 'Keep the newest snapshot in view' : 'Viewing a saved day';
}

function stopFollowing(): void {
    if (state.follow || state.preset !== null) {
        state.follow = false;
        state.preset = null;
        syncRangeControls();
    }
}

rangeButtons.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-range]');
    if (!button) {
        return;
    }
    const value = button.dataset.range;
    state.preset = value === 'day' ? 'day' : (Number(value) as RangePreset);
    state.follow = true;
    syncRangeControls();
    applyRange();
});

liveButton.addEventListener('click', () => {
    state.follow = !state.follow;
    if (state.follow) {
        applyRange();
    } else {
        state.preset = null;
    }
    syncRangeControls();
});

// A manual pan/zoom in the plot (or on the time axis) stops following; price-axis drags don't.
function inTimeArea(clientX: number): boolean {
    return clientX - chartEl.getBoundingClientRect().left <= chart.timeScale().width();
}

let dragStart: number | null = null;
chartEl.addEventListener('wheel', (event) => {
    if (inTimeArea(event.clientX)) {
        stopFollowing();
    }
}, { passive: true, capture: true });
chartEl.addEventListener('pointerdown', (event) => {
    dragStart = inTimeArea(event.clientX) ? event.clientX : null;
}, { capture: true });
window.addEventListener('pointermove', (event) => {
    if (dragStart !== null && event.buttons && Math.abs(event.clientX - dragStart) > 4) {
        dragStart = null;
        stopFollowing();
    }
});
window.addEventListener('pointerup', () => {
    dragStart = null;
});

// ---------------------------------------------------------------- tooltip

chart.subscribeCrosshairMove((param: MouseEventParams) => {
    const snap = param.time === undefined ? undefined : snapshotByTime.get(param.time as number);
    if (!param.point || !snap) {
        tooltip.hidden = true;
        return;
    }
    const rows: Array<{ strike: number; value: number }> = [];
    for (const [strike, series] of seriesByStrike) {
        const data = param.seriesData.get(series);
        if (!state.hidden.has(strike) && data && 'value' in data) {
            rows.push({ strike, value: data.value });
        }
    }
    rows.sort((a, b) => b.value - a.value);
    renderTooltip(snap, rows);
    positionTooltip(param.point.x, param.point.y);
});

function span(className: string, text: string): HTMLSpanElement {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
}

function renderTooltip(snap: Snapshot, rows: Array<{ strike: number; value: number }>): void {
    const shifted = snap.t + IST_OFFSET_S;
    const head = document.createElement('div');
    head.className = 'tt-head';
    head.append(span('tt-time', clock(shifted, true)), span('tt-date', formatDay(new Date(shifted * 1000).toISOString().slice(0, 10), false)));

    const atmPcr = new Map(snap.s).get(snap.atm);
    let atmText = `ATM ${snap.atm}`;
    if (atmPcr === null || atmPcr === undefined) {
        atmText += ' · PCR N/A';
    } else {
        atmText += ` · PCR ${formatPcr(atmPcr)}`;
        if (!inRange(atmPcr)) {
            atmText += atmPcr <= state.pcrMin ? ' (below range)' : ' (above range)';
        }
    }
    const atmLine = span('tt-atm', atmText);
    atmLine.style.display = 'block';

    const body = rows.map(({ strike, value }) => {
        const row = document.createElement('div');
        row.className = 'tt-row';
        const name = span('tt-strike', String(strike));
        if (strike === snap.atm) {
            name.append(span('tag', 'ATM'));
        }
        row.append(makeKey(strike, strike === latestAtm), span('tt-value', formatPcr(value)), name);
        return row;
    });
    if (!body.length) {
        const none = document.createElement('div');
        none.className = 'tt-empty';
        none.textContent = 'No visible strikes in range';
        body.push(none);
    }
    tooltip.replaceChildren(head, atmLine, ...body);
}

function positionTooltip(x: number, y: number): void {
    tooltip.hidden = false;
    const gap = 16;
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const paneWidth = chart.timeScale().width();
    const paneHeight = chartEl.clientHeight;
    let left = x + gap;
    if (left + width > paneWidth) {
        left = x - gap - width;
    }
    let top = y + gap;
    if (top + height > paneHeight - 4) {
        top = paneHeight - height - 4;
    }
    tooltip.style.transform = `translate(${Math.max(4, left)}px, ${Math.max(4, top)}px)`;
}

// ---------------------------------------------------------------- legend

function latestValues(): Map<number, number> {
    const wanted = new Set(strikes);
    const latest = new Map<number, number>();
    for (let i = state.snapshots.length - 1; i >= 0 && latest.size < wanted.size; i--) {
        for (const [strike, pcr] of state.snapshots[i].s) {
            if (pcr !== null && wanted.has(strike) && !latest.has(strike)) {
                latest.set(strike, pcr);
            }
        }
    }
    return latest;
}

function renderLegend(): void {
    const latest = latestValues();
    const rows = strikes.map((strike) => {
        const row = document.createElement('li');
        row.className = 'legend-row';
        row.classList.toggle('is-atm', strike === latestAtm);
        row.dataset.strike = String(strike);
        row.tabIndex = 0;
        row.setAttribute('role', 'checkbox');

        const name = span('strike', String(strike));
        if (strike === latestAtm) {
            name.append(span('tag', 'ATM'));
        }
        const pcr = latest.get(strike);
        const value = span('value', pcr === undefined ? 'N/A' : formatPcr(pcr));
        if (pcr !== undefined && !inRange(pcr)) {
            value.append(span('flag', pcr <= state.pcrMin ? 'below range' : 'above range'));
        }
        row.append(makeKey(strike, strike === latestAtm), name, value);
        return row;
    });
    legendList.replaceChildren(...rows);
    syncLegendState();
}

function syncLegendState(): void {
    for (const row of legendList.querySelectorAll<HTMLElement>('.legend-row')) {
        const strike = Number(row.dataset.strike);
        const hidden = state.hidden.has(strike);
        row.classList.toggle('is-hidden', hidden);
        row.classList.toggle('is-highlighted', state.highlighted === strike);
        row.setAttribute('aria-checked', String(!hidden));
        row.title = hidden ? 'Hidden — click to show' : 'Click to hide · double-click to isolate';
    }
}

function visibilityChanged(): void {
    updateDots();
    restyle();
    syncLegendState();
}

function toggleStrike(strike: number): void {
    if (!state.hidden.delete(strike)) {
        state.hidden.add(strike);
    }
    visibilityChanged();
}

function isolateStrike(strike: number): void {
    const others = strikes.filter((other) => other !== strike);
    const alreadyIsolated = !state.hidden.has(strike) && others.every((other) => state.hidden.has(other));
    state.hidden = alreadyIsolated ? new Set() : new Set(others);
    visibilityChanged();
}

function highlight(strike: number | null): void {
    if (state.highlighted !== strike) {
        state.highlighted = strike;
        restyle();
        syncLegendState();
    }
}

function strikeFromEvent(event: Event): number | null {
    const row = (event.target as Element | null)?.closest<HTMLElement>('.legend-row');
    return row ? Number(row.dataset.strike) : null;
}

legendList.addEventListener('click', (event) => {
    const strike = strikeFromEvent(event);
    if (strike !== null) {
        toggleStrike(strike);
    }
});
// The two clicks of a double-click toggle twice (net no change) before this runs.
legendList.addEventListener('dblclick', (event) => {
    const strike = strikeFromEvent(event);
    if (strike !== null) {
        isolateStrike(strike);
    }
});
legendList.addEventListener('keydown', (event) => {
    const strike = strikeFromEvent(event);
    if (strike !== null && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        if (event.shiftKey) {
            isolateStrike(strike);
        } else {
            toggleStrike(strike);
        }
    }
});
legendList.addEventListener('pointerover', (event) => highlight(strikeFromEvent(event)));
legendList.addEventListener('pointerleave', () => highlight(null));
legendList.addEventListener('focusin', (event) => highlight(strikeFromEvent(event)));
legendList.addEventListener('focusout', () => highlight(null));

el<HTMLButtonElement>('show-all').addEventListener('click', () => {
    state.hidden.clear();
    visibilityChanged();
});
el<HTMLButtonElement>('hide-all').addEventListener('click', () => {
    state.hidden = new Set(strikes);
    visibilityChanged();
});

// ---------------------------------------------------------------- header, status, empty state

function renderStatus(): void {
    const payload = state.payload;
    const last = state.snapshots.length ? state.snapshots[state.snapshots.length - 1] : null;

    atmChip.hidden = latestAtm === null;
    atmChip.textContent = latestAtm === null ? '' : `ATM ${latestAtm}`;

    const sub: string[] = [];
    if (payload) {
        sub.push(formatDay(payload.date));
        sub.push(payload.live ? 'live' : 'saved day');
    }
    if (last) {
        sub.push(`latest ${clock(last.t + IST_OFFSET_S, true)} IST`);
    }
    sub.push(rangeText());
    subtitle.textContent = sub.join(' · ');

    const parts: string[] = [];
    if (payload) {
        parts.push(`Watching ${payload.path}`);
        if (payload.status === 'error') {
            parts.push(`Cannot read file: ${payload.error ?? 'unknown error'}`);
        }
        parts.push(`${state.snapshots.length} snapshots`, `${visiblePoints} visible points`);
    }
    parts.push({ connecting: 'Connecting…', open: 'Connected', retrying: 'Disconnected — retrying…' }[state.connection]);
    statusEl.textContent = parts.join('  |  ');

    renderEmpty();
    syncRangeControls();
}

function renderEmpty(): void {
    const payload = state.payload;
    let message = '';
    if (!payload) {
        message = state.connection === 'retrying' ? 'Cannot reach the chart server — retrying…' : 'Connecting…';
    } else if (!state.snapshots.length) {
        if (payload.status === 'missing') {
            message = payload.live ? `Waiting for today's file\n${payload.path}` : `No file for this day\n${payload.path}`;
        } else if (payload.status === 'error') {
            message = `Cannot read ${payload.path}\n${payload.error ?? ''}`;
        } else {
            message = 'Waiting for snapshots…';
        }
    } else if (!strikes.length) {
        message = `No PCR values within ${rangeText()}`;
    }
    emptyEl.hidden = !message;
    emptyEl.textContent = message;
}

// ---------------------------------------------------------------- controls: PCR range, ATM dots, theme

pcrMinInput.value = String(state.pcrMin);
pcrMaxInput.value = String(state.pcrMax);
atmDotsInput.checked = state.atmDots;

let pcrTimer: number | undefined;
function onPcrInput(): void {
    window.clearTimeout(pcrTimer);
    pcrTimer = window.setTimeout(() => {
        const min = Number(pcrMinInput.value);
        const max = Number(pcrMaxInput.value);
        const valid = pcrMinInput.value.trim() !== '' && pcrMaxInput.value.trim() !== ''
            && Number.isFinite(min) && Number.isFinite(max) && min < max;
        pcrMinInput.setAttribute('aria-invalid', String(!valid));
        pcrMaxInput.setAttribute('aria-invalid', String(!valid));
        if (!valid || (min === state.pcrMin && max === state.pcrMax)) {
            return;
        }
        state.pcrMin = min;
        state.pcrMax = max;
        save('pcrMin', String(min));
        save('pcrMax', String(max));
        rebuild(false);
    }, 250);
}
pcrMinInput.addEventListener('input', onPcrInput);
pcrMaxInput.addEventListener('input', onPcrInput);

atmDotsInput.addEventListener('change', () => {
    state.atmDots = atmDotsInput.checked;
    save('atmDots', state.atmDots ? '1' : '0');
    restyle();
});

function applyTheme(): void {
    theme = readTheme();
    applyChartTheme();
    restyle();
    renderLegend();
    const dark = effectiveTheme() === 'dark';
    // SVG elements have no .hidden property; toggle the attribute instead.
    document.getElementById('icon-moon')?.toggleAttribute('hidden', dark);
    document.getElementById('icon-sun')?.toggleAttribute('hidden', !dark);
    themeButton.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}

themeButton.addEventListener('click', () => {
    const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    save('theme', next);
    applyTheme();
});
darkQuery.addEventListener('change', () => {
    if (!document.documentElement.dataset.theme) {
        applyTheme();
    }
});

// ---------------------------------------------------------------- data: day list + live stream

async function refreshDays(): Promise<void> {
    if (document.activeElement === dateSelect) {
        return; // don't swap options under an open dropdown
    }
    try {
        const response = await fetch('/api/days', { cache: 'no-store' });
        if (!response.ok) {
            return;
        }
        const data = (await response.json()) as DaysResponse;
        const options = [new Option(`Live · today (${formatDay(data.today, false)})`, 'today'),
            ...data.days.map((day) => new Option(formatDay(day), day))];
        if (!options.some((option) => option.value === state.date)) {
            options.push(new Option(formatDay(state.date), state.date));
        }
        dateSelect.replaceChildren(...options);
        dateSelect.value = state.date;
    } catch {
        // Server unreachable; the stream's status line already says so.
    }
}

function onPayload(payload: PcrPayload): void {
    const newDay = state.payload?.date !== payload.date;
    // Like the Python viewer, a read error keeps the last good data for the same day.
    if (payload.status !== 'error' || newDay) {
        state.snapshots = payload.snapshots;
    }
    state.payload = payload;
    chartCard.classList.remove('is-loading');
    rebuild(newDay);
}

let source: EventSource | null = null;
function connect(): void {
    source?.close();
    state.connection = 'connecting';
    chartCard.classList.toggle('is-loading', state.payload !== null);
    const stream = new EventSource(`/api/stream?date=${encodeURIComponent(state.date)}`);
    source = stream;
    stream.addEventListener('pcr', (event) => {
        if (source === stream) {
            onPayload(JSON.parse((event as MessageEvent<string>).data) as PcrPayload);
        }
    });
    stream.addEventListener('open', () => {
        state.connection = 'open';
        renderStatus();
    });
    stream.addEventListener('error', () => {
        state.connection = 'retrying';
        renderStatus();
    });
}

dateSelect.addEventListener('change', () => {
    state.date = dateSelect.value;
    state.preset = 'day';
    state.follow = state.date === 'today';
    syncRangeControls();
    connect();
});

// ---------------------------------------------------------------- start

applyTheme();
syncRangeControls();
renderStatus();
connect();
void refreshDays();
window.setInterval(() => void refreshDays(), 60_000);
