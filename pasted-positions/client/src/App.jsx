import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DailyAnalysis from './components/DailyAnalysis.jsx';
import DailyCandle from './components/DailyCandle.jsx';
import DataTable from './components/DataTable.jsx';
import Dropzone from './components/Dropzone.jsx';
import LoginBanner from './components/LoginBanner.jsx';
import NearThreshold, { useNearPct } from './components/NearThreshold.jsx';
import { useClock } from './components/StdDevTable.jsx';
import TopOi from './components/TopOi.jsx';
import WorkbookPath from './components/WorkbookPath.jsx';
import { parseFile, parseText, readWorkbookSheet } from './lib/api.js';
import { liveRequest, readPositions } from './lib/positions.js';
import { atmIv, daysToExpiry, standardDeviation } from './lib/stdDev.js';
import { useLiveDaily } from './lib/useLiveDaily.js';
import { useLiveGreeks } from './lib/useLiveGreeks.js';
import { useLiveOi } from './lib/useLiveOi.js';
import { useTotalSheet } from './lib/useTotalSheet.js';

// A sheet opened by path is read again this long after the last read finished, or twice as long as that read took
// if longer, so a slow read (many conditional-formatting colours) doesn't keep Excel busy
const FOLLOW_MS = 2000;
const AUTO_KEY = 'workbook-auto-refresh';

function readAuto() {
  try {
    return localStorage.getItem(AUTO_KEY) !== 'false';
  } catch {
    return true;
  }
}

/** How a read of a linked workbook went, from its `source`. */
function linkStatus(source) {
  return { state: source.via, readAt: source.readAt, modifiedAt: source.modifiedAt ?? null };
}

function isEditable(target) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]'));
}

function hasDropPayload(event) {
  const types = Array.from(event.dataTransfer?.types ?? []);
  return types.includes('Files') || types.includes('text/plain');
}

/** Clipboard text, and its HTML (which carries cell colours) where the browser lets us read it. */
async function readClipboard() {
  try {
    // Unsanitized: the same HTML a Ctrl+V paste gets, with Excel's <style> block intact
    const items = await navigator.clipboard.read({ unsanitized: ['text/html'] });
    const item = items.find((entry) => entry.types.includes('text/plain'));
    if (item) {
      const read = async (type) => (item.types.includes(type) ? (await item.getType(type)).text() : '');
      return { text: await read('text/plain'), html: await read('text/html') };
    }
  } catch {
    // Older browsers can only read plain text
  }
  return { text: await navigator.clipboard.readText(), html: '' };
}

function timeLabel(date) {
  return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function exportName(result, sheet) {
  let base;
  if (result.source.kind === 'paste') {
    const d = result.receivedAt;
    const pad = (n) => String(n).padStart(2, '0');
    base = `pasted-positions-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  } else {
    base = result.source.name.replace(/\.[^.]+$/, '');
    if (result.sheets.length > 1 || result.source.kind === 'path') base += `-${sheet.name}`;
  }
  return base.replace(/[\\/:*?"<>|]+/g, '-');
}

export default function App() {
  const [result, setResult] = useState(null); // { id, source, sheets, receivedAt }
  const [sheetIndex, setSheetIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const latestRequest = useRef(0);
  // The workbook sheet the table follows ({ path, sheet }), when it was opened by path, and how its last read went
  const [link, setLink] = useState(null);
  const [status, setStatus] = useState(null);
  const [auto, setAuto] = useState(readAuto);
  const [reloads, setReloads] = useState(0);
  const reloadNow = useRef(false);
  const token = useRef(null);
  // NIFTY 50, tick by tick: the daily analysis card, and the expiry P&L of the positions
  const daily = useLiveDaily();
  // How close to today's high / low counts as near: the table's Near To rows and the chart's badges
  const [nearPct, setNearPct] = useNearPct();
  const sheet = result?.sheets[sheetIndex];
  // The sheet's option positions: their expiries, the options to price and the nearest expiry (all empty / null when
  // the sheet isn't a list of options, or there is no sheet)
  const request = useMemo(() => liveRequest(sheet ? readPositions(sheet) : null), [sheet]);
  // The NIFTY strikes with the most open interest: the Top 3 OI card, the candle chart's R / S bands, and Max CE / PE
  // OI in the positions header. Of the sheet's expiry when every position in it has the same one, else the nearest.
  const oiExpiry = request.expiries.length === 1 ? request.expiries[0] : null;
  const topOi = useLiveOi(oiExpiry);
  // The time now, every 30 seconds: the time to expiry of the standard deviation, in the table and on the chart
  const now = useClock();
  // The expiry of the chart's SD lines: the positions' nearest one (the Std Deviation table's) while it trades, else
  // the Top 3 OI card's, the nearest that trades. Its ATM strikes come with the greeks for its ATM IV.
  const sdExpiry =
    request.nearest && daysToExpiry(request.nearest, now) > 0 ? request.nearest : (topOi.oi?.expiry ?? null);
  // One greeks stream for the page: the positions' expiries and prices, and the SD expiry's ATM strikes
  const greeksExpiries = useMemo(
    () => (sdExpiry && !request.expiries.includes(sdExpiry) ? [sdExpiry, ...request.expiries] : request.expiries),
    [request, sdExpiry],
  );
  const greeks = useLiveGreeks(greeksExpiries, request.quotes, sdExpiry);
  // ±1 / ±2 SD of NIFTY around its LTP to that expiry, for the candle chart: the same as the table's Lower / Upper
  const niftyLtp = daily.daily?.ltp ?? null;
  const sdAtm = useMemo(
    () => (sdExpiry ? atmIv(greeks.greeks[sdExpiry]?.strikes, niftyLtp) : null),
    [greeks.greeks, sdExpiry, niftyLtp],
  );
  const chartSd = useMemo(
    () => (sdExpiry ? standardDeviation({ expiry: sdExpiry, ltp: niftyLtp, atm: sdAtm, now }) : null),
    [sdExpiry, niftyLtp, sdAtm, now],
  );
  // The workbook's "Total" sheet of closed trades, for the booked P&L: a dropped workbook's, or read alongside the
  // sheet followed by path
  const totalSheet = useTotalSheet({
    path: link?.path ?? null,
    parsed: result && result.source.kind !== 'paste' ? result.sheets : null,
    auto,
    reloads,
  });

  // Only the most recent paste/drop/open wins if several are in flight. `follow` is the { path, sheet } of a sheet
  // opened by path, which is then read again for changes; anything else stops that.
  const run = useCallback(async (request, follow = null) => {
    const id = ++latestRequest.current;
    setBusy(true);
    setError('');
    try {
      const data = await request();
      if (id !== latestRequest.current) return;
      setResult({ ...data, id, receivedAt: new Date() });
      setSheetIndex(0);
      setLink(follow);
      token.current = data.token ?? null;
      setStatus(follow ? linkStatus(data.source) : null);
    } catch (err) {
      if (id === latestRequest.current) setError(err.message);
    } finally {
      if (id === latestRequest.current) setBusy(false);
    }
  }, []);

  const handleText = useCallback((text, html) => run(() => parseText(text, html)), [run]);
  const handleFile = useCallback((file) => run(() => parseFile(file)), [run]);
  const openSheet = useCallback(
    (path, sheet) => run(() => readWorkbookSheet(path, sheet), { path, sheet }),
    [run],
  );

  // A sheet opened by path follows the workbook: read again every few seconds (with auto-refresh) or on Reload. An
  // unchanged sheet costs nothing; a changed one replaces the table's data in place, so its sort, filter and open
  // panels stay. A busy Excel or a failed read keeps the last data and says why.
  const resultId = result?.id;
  useEffect(() => {
    if (!link) return undefined;
    const controller = new AbortController();
    let timer = null;

    async function check(manual) {
      const started = performance.now();
      if (manual) setStatus((prev) => ({ ...prev, reloading: true }));
      try {
        const data = await readWorkbookSheet(link.path, link.sheet, token.current, controller.signal);
        if (controller.signal.aborted) return;
        token.current = data.token;
        setStatus(linkStatus(data.source));
        if (!data.unchanged) {
          setResult((prev) => (prev?.id === resultId ? { ...prev, source: data.source, sheets: data.sheets } : prev));
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setStatus((prev) => ({
          ...prev,
          state: err.busy ? 'busy' : 'error',
          message: err.message,
          reloading: false,
        }));
      }
      if (auto) timer = setTimeout(() => check(false), Math.max(FOLLOW_MS, 2 * (performance.now() - started)));
    }

    if (reloadNow.current) {
      reloadNow.current = false;
      check(true);
    } else if (auto) {
      timer = setTimeout(() => check(false), FOLLOW_MS);
    }
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [link, auto, reloads, resultId]);

  const reload = useCallback(() => {
    reloadNow.current = true;
    setReloads((n) => n + 1);
  }, []);

  const changeAuto = useCallback((next) => {
    setAuto(next);
    try {
      localStorage.setItem(AUTO_KEY, String(next));
    } catch {
      // Not remembered in a private window
    }
  }, []);

  // Ctrl+V anywhere on the page (except inside the filter box)
  useEffect(() => {
    function onPaste(event) {
      if (isEditable(event.target) || !event.clipboardData) return;
      const { clipboardData } = event;
      // Excel also puts a picture of the cells on the clipboard, so prefer the text
      const text = clipboardData.getData('text/plain');
      if (text.trim()) {
        event.preventDefault();
        handleText(text, clipboardData.getData('text/html'));
      } else if (clipboardData.files.length) {
        event.preventDefault();
        handleFile(clipboardData.files[0]);
      }
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleText, handleFile]);

  // The whole window is a drop target, so a near-miss drop doesn't open the file in the browser
  useEffect(() => {
    let depth = 0;
    function onDragEnter(event) {
      if (!hasDropPayload(event)) return;
      depth += 1;
      setDragging(true);
    }
    function onDragLeave(event) {
      if (!hasDropPayload(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    }
    function onDragOver(event) {
      if (!hasDropPayload(event) || isEditable(event.target)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
    function onDrop(event) {
      depth = 0;
      setDragging(false);
      if (!hasDropPayload(event) || isEditable(event.target)) return;
      event.preventDefault();
      const file = event.dataTransfer.files[0];
      if (file) {
        handleFile(file);
        return;
      }
      const text = event.dataTransfer.getData('text/plain');
      if (text.trim()) handleText(text, event.dataTransfer.getData('text/html'));
    }
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleText, handleFile]);

  async function pasteFromClipboard() {
    let clipboard;
    try {
      clipboard = await readClipboard();
    } catch {
      setError('The browser blocked clipboard access. Press Ctrl+V on the page instead.');
      return;
    }
    if (!clipboard.text.trim()) {
      setError('The clipboard is empty. Copy some cells first.');
      return;
    }
    handleText(clipboard.text, clipboard.html);
  }

  function clear() {
    latestRequest.current += 1;
    setBusy(false);
    setResult(null);
    setError('');
    setLink(null);
    setStatus(null);
  }

  let title = '';
  if (result?.source.kind === 'paste') title = `Pasted at ${timeLabel(result.receivedAt)}`;
  else if (result?.source.kind === 'path') title = `${result.source.name} › ${result.source.sheet}`;
  else if (result) title = result.source.name;

  return (
    <div className="page">
      <header className="page-header">
        <h1>Pasted Positions</h1>
        <p>
          Paste a block of cells copied from Excel or a web page, drop a spreadsheet, or open one by its path, to see
          it as a table.
        </p>
      </header>

      <LoginBanner />

      <Dropzone
        compact={Boolean(result)}
        dragging={dragging}
        busy={busy}
        onFile={handleFile}
        onPasteClick={pasteFromClipboard}
      />

      <WorkbookPath
        busy={busy}
        link={link}
        status={status}
        auto={auto}
        onAutoChange={changeAuto}
        onOpen={openSheet}
        onReload={reload}
      />

      {error && (
        <div className="alert" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}

      <NearThreshold value={nearPct} onChange={setNearPct} />

      <DailyAnalysis live={daily} nearPct={nearPct} />

      <DailyCandle live={daily} oi={topOi.oi} sd={chartSd} nearPct={nearPct} />

      <TopOi live={topOi} />

      {result && sheet && (
        <section className="results" aria-label="Parsed data">
          {result.sheets.length > 1 && (
            <div className="sheet-tabs" role="tablist" aria-label="Sheets">
              {result.sheets.map((s, i) => (
                <button
                  key={s.name}
                  type="button"
                  role="tab"
                  aria-selected={i === sheetIndex}
                  className="sheet-tab"
                  onClick={() => setSheetIndex(i)}
                >
                  {s.name}
                  <span className="sheet-tab-count">{s.rows.length}</span>
                </button>
              ))}
            </div>
          )}
          <DataTable
            key={`${result.id}-${sheetIndex}`}
            sheet={sheet}
            title={title}
            exportName={exportName(result, sheet)}
            onClear={clear}
            live={greeks}
            now={now}
            nifty={daily.daily}
            totalSheet={totalSheet}
            topOi={topOi.oi}
          />
        </section>
      )}
    </div>
  );
}
