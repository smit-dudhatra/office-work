import { useEffect, useMemo, useRef, useState } from 'react';
import { listWorkbookSheets, readWorkbookSheet } from './api.js';
import { TOTAL_SHEET_RE } from './booked.js';

// As for the followed sheet: read again this long after the last read finished, or twice as long as it took
const FOLLOW_MS = 2000;
// A workbook without a "Total" sheet is looked at again this often, in case one is added
const MISSING_MS = 10_000;

const OFF = { state: 'off' };
const LOADING = { state: 'loading' };

/**
 * The workbook's "Total" sheet (any case), for the booked P&L: { state, table?, sheet?, message? }.
 * - 'off': nothing to read (a paste, or a dropped file without one);
 * - 'loading': the first read is on its way;
 * - 'missing': the workbook has no such sheet (looked for again every 10 seconds);
 * - 'ready': `table` is the sheet as parsed, `sheet` its name;
 * - 'error': it couldn't be read, `message` says why. A failure after a good read keeps 'ready' and its table, with
 *   the `message`.
 *
 * `parsed` is the sheets already parsed (a dropped workbook's, or the sheet followed by path): one of them that is
 * the Total sheet is used as it is. Otherwise, the workbook at `path` (opened by path) is read on its own, without
 * colours, as the followed sheet is: every few seconds with `auto`, and again whenever `reloads` changes (Reload).
 */
export function useTotalSheet({ path, parsed, auto, reloads }) {
  const inParsed = useMemo(() => parsed?.find((sheet) => TOTAL_SHEET_RE.test(sheet.name)) ?? null, [parsed]);
  const follow = inParsed ? null : path;
  const [read, setRead] = useState({ path: null, ...LOADING });
  // The sheet's name in the workbook and the token of its last read, kept across Reloads; reset for another workbook
  const found = useRef({ path: null, name: null, token: null });

  useEffect(() => {
    if (!follow) return undefined;
    if (found.current.path !== follow) found.current = { path: follow, name: null, token: null };
    const memo = found.current;
    const controller = new AbortController();
    let timer = null;

    async function check() {
      const started = performance.now();
      let wait = FOLLOW_MS;
      try {
        if (!memo.name) {
          const listed = await listWorkbookSheets(follow, controller.signal);
          memo.name = listed.sheets.find((sheet) => TOTAL_SHEET_RE.test(sheet.name))?.name ?? null;
          memo.token = null;
        }
        if (!memo.name) {
          setRead({ path: follow, state: 'missing' });
          wait = MISSING_MS;
        } else {
          const data = await readWorkbookSheet(follow, memo.name, memo.token, controller.signal, { colors: false });
          memo.token = data.token;
          if (!data.unchanged) setRead({ path: follow, state: 'ready', table: data.sheets[0], sheet: memo.name });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        // Busy Excel (a cell being edited): keep what was read. Anything else: look for the sheet again next time
        // (renamed, removed, or the file moved), keeping the last table meanwhile.
        if (!err.busy) {
          memo.name = null;
          memo.token = null;
          setRead((prev) =>
            prev.path === follow && prev.table
              ? { ...prev, message: err.message }
              : { path: follow, state: 'error', message: err.message },
          );
        }
      }
      if (auto) timer = setTimeout(check, Math.max(wait, 2 * (performance.now() - started)));
    }

    check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [follow, auto, reloads]);

  return useMemo(() => {
    if (inParsed) return { state: 'ready', table: inParsed, sheet: inParsed.name };
    if (!follow) return OFF;
    return read.path === follow ? read : LOADING;
  }, [inParsed, follow, read]);
}
