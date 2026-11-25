import { useRef, useState } from 'react';
import { browseWorkbook, listWorkbookSheets } from '../lib/api.js';

// The last workbook opened by path and its sheet, so the path is filled in and the sheet chosen again next time
const LINK_KEY = 'workbook-link';

function readSavedLink() {
  try {
    const saved = JSON.parse(localStorage.getItem(LINK_KEY));
    return typeof saved?.path === 'string' ? saved : null;
  } catch {
    return null;
  }
}

function saveLink(link) {
  try {
    localStorage.setItem(LINK_KEY, JSON.stringify(link));
  } catch {
    // Private window or blocked storage: it just isn't remembered
  }
}

function samePath(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

function timeLabel(ms) {
  return new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.75"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13l3 4M12 13l-3 4" />
    </svg>
  );
}

function ReloadIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
    </svg>
  );
}

/** Where the table's data comes from and when it was last checked. */
function LinkStatus({ status, auto }) {
  if (!status) return null;
  const checked = status.readAt ? ` · ${auto ? 'checked' : 'read'} ${timeLabel(status.readAt)}` : '';
  let dot;
  let text;
  switch (status.state) {
    case 'excel':
      dot = 'is-live';
      text = `Live from Excel (the open workbook, unsaved edits included)${checked}`;
      break;
    case 'file':
      dot = '';
      text = `Saved file${status.modifiedAt ? `, saved ${timeLabel(status.modifiedAt)}` : ''} (not open in Excel)${checked}`;
      break;
    case 'busy':
      dot = 'is-busy';
      text = `${status.message} Showing the last read; trying again.`;
      break;
    default:
      dot = 'is-error';
      text = `${status.message}${auto ? ' Trying again.' : ''}`;
  }
  return (
    <p className="workbook-status" role="status">
      <span className={`status-dot ${dot}`} aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

/**
 * Open an Excel file by its path on this computer and choose the sheet the table shows. `link` is the
 * { path, sheet } the table follows (null when it shows something else), `status` how its last read went:
 * { state: 'excel' | 'file' | 'busy' | 'error', message, readAt, modifiedAt, reloading }.
 */
export default function WorkbookPath({ busy, link, status, auto, onAutoChange, onOpen, onReload }) {
  const [input, setInput] = useState(() => readSavedLink()?.path ?? '');
  const [sheets, setSheets] = useState(null); // the server's answer: { path, name, via, sheets, notes }
  const [listing, setListing] = useState({ loading: false, error: '' });
  const [chosen, setChosen] = useState('');
  const [followed, setFollowed] = useState(link);
  const [browsing, setBrowsing] = useState(false);
  const latest = useRef(0);
  const openButton = useRef(null);

  // Once the table shows something else (a paste, a drop, Clear), no sheet is chosen, so choosing it loads it again
  if (link !== followed) {
    setFollowed(link);
    if (!link) setChosen('');
  }

  function open(path, sheet) {
    setChosen(sheet);
    saveLink({ path, sheet });
    onOpen(path, sheet);
  }

  async function loadSheets(event) {
    event.preventDefault();
    const id = ++latest.current;
    setListing({ loading: true, error: '' });
    try {
      const found = await listWorkbookSheets(input);
      if (id !== latest.current) return;
      setSheets(found);
      setListing({ loading: false, error: '' });
      setInput(found.path);
      // The sheet the table already follows, else the one chosen last time for this file, else the only one
      const saved = readSavedLink();
      const names = found.sheets.map((sheet) => sheet.name);
      const visible = found.sheets.filter((sheet) => !sheet.hidden);
      const current = link && samePath(link.path, found.path) && names.includes(link.sheet) ? link.sheet : '';
      let pick = current;
      if (!pick && samePath(saved?.path, found.path) && names.includes(saved.sheet)) pick = saved.sheet;
      if (!pick && visible.length === 1) pick = visible[0].name;
      setChosen(pick);
      if (pick && pick !== current) open(found.path, pick);
      else saveLink({ path: found.path, sheet: pick || null });
    } catch (err) {
      if (id !== latest.current) return;
      setSheets(null);
      setListing({ loading: false, error: err.message });
    }
  }

  // The Windows "Open" dialog, on the computer running the server: the chosen file's path goes in the box, ready to
  // Open (a browser's own file picker never says where a file is)
  async function browse() {
    setBrowsing(true);
    setListing((prev) => ({ ...prev, error: '' }));
    try {
      const picked = await browseWorkbook(input);
      if (picked.path) {
        setInput(picked.path);
        openButton.current?.focus();
      }
    } catch (err) {
      setListing((prev) => ({ ...prev, error: err.message }));
    } finally {
      setBrowsing(false);
    }
  }

  const following = Boolean(link && sheets && samePath(link.path, sheets.path));
  // The sheet being opened while it loads, then the one the table shows (a sheet that failed to open isn't)
  const shown = following && !busy ? link.sheet : chosen;

  return (
    <section className="workbook" aria-label="Open an Excel file by its path">
      <form className="workbook-row" onSubmit={loadSheets}>
        <span className="workbook-icon"><FileIcon /></span>
        <label className="workbook-label" htmlFor="workbook-path">Excel file path</label>
        <input
          id="workbook-path"
          className="search workbook-path"
          type="text"
          spellCheck={false}
          autoComplete="off"
          placeholder="D:\trades\positions.xlsx"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <button
          type="button"
          className="btn"
          onClick={browse}
          disabled={browsing}
          title="Choose the file in the Windows Open dialog (opens on the computer running the server)"
        >
          {browsing ? 'Choose in the dialog…' : 'Browse…'}
        </button>
        <button
          ref={openButton}
          type="submit"
          className="btn btn-primary"
          disabled={listing.loading || busy || !input.trim()}
        >
          {listing.loading ? 'Opening…' : 'Open'}
        </button>
      </form>

      {listing.error && <p className="workbook-error" role="alert">{listing.error}</p>}

      {sheets && (
        <div className="workbook-row">
          <label className="workbook-label" htmlFor="workbook-sheet">Sheet</label>
          <select
            id="workbook-sheet"
            className="search workbook-select"
            value={shown}
            disabled={busy}
            onChange={(event) => open(sheets.path, event.target.value)}
          >
            {!shown && <option value="" disabled>Choose a sheet to scan…</option>}
            {sheets.sheets.map((sheet) => (
              <option key={sheet.name} value={sheet.name}>
                {sheet.name}{sheet.hidden ? ' (hidden)' : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn workbook-reload"
            onClick={onReload}
            disabled={!following || busy || status?.reloading}
            aria-busy={status?.reloading ? 'true' : undefined}
            title="Read the sheet again now"
          >
            <ReloadIcon />
            Reload
          </button>
          <label className="workbook-auto">
            <input type="checkbox" checked={auto} onChange={(event) => onAutoChange(event.target.checked)} />
            Auto-refresh
          </label>
          {!following && (
            <span className="workbook-source">
              {sheets.name} · {sheets.via === 'excel' ? 'open in Excel' : 'saved file, not open in Excel'}
            </span>
          )}
        </div>
      )}

      {sheets?.notes?.length > 0 && <p className="workbook-note">{sheets.notes.join(' ')}</p>}
      {following && <LinkStatus status={status} auto={auto} />}
    </section>
  );
}
