import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// Workbooks open in Excel, read through powershell/excel.ps1: one PowerShell process, started on the first request,
// answering one request at a time, and closed after a while without any (so Excel can go when its window is closed).

// In powershell/, not server/ (which `npm run dev` watches): a change to it is picked up when the worker next starts
const SCRIPT = fileURLToPath(new URL('../powershell/excel.ps1', import.meta.url));
// The first request also compiles the script's C# part (a few seconds); a read takes up to ~3 s of colour probing
const TIMEOUT_MS = 30_000;
const IDLE_MS = 2 * 60_000;
// After PowerShell fails to start this many times in a row (e.g. blocked by policy), stop trying for a while
const MAX_FAILED_STARTS = 2;
const RETRY_AFTER_MS = 5 * 60_000;

/** Excel is refusing calls: a cell is being edited or a dialog is open. */
export class ExcelBusyError extends Error {
  constructor() {
    super('Excel is busy: finish editing the cell (Enter or Esc) or close the open dialog.');
  }
}

let worker = null;
let nextId = 0;
let failedStarts = 0;
let unavailableUntil = 0;

/** JSON with every non-ASCII character escaped, so PowerShell reads it right whatever its code page. */
function asciiJson(value) {
  return JSON.stringify(value).replace(/[^\x00-\x7f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function start() {
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
    { windowsHide: true },
  );
  const state = { child, pending: new Map(), stderr: '', answered: false, idle: null };

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      return;
    }
    state.answered = true;
    failedStarts = 0;
    const entry = state.pending.get(reply.id);
    if (!entry) return;
    state.pending.delete(reply.id);
    clearTimeout(entry.timer);
    entry.resolve(reply);
  });
  child.stderr.on('data', (chunk) => {
    state.stderr = (state.stderr + chunk).slice(-4000);
  });
  // Writing to a worker that has died fails here; its 'exit' rejects what's pending
  child.stdin.on('error', () => {});

  const fail = (message) => {
    if (worker === state) worker = null;
    clearTimeout(state.idle);
    if (!state.answered && ++failedStarts >= MAX_FAILED_STARTS) unavailableUntil = Date.now() + RETRY_AFTER_MS;
    for (const entry of state.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
    state.pending.clear();
  };
  child.on('error', (err) => fail(`PowerShell could not start (${err.message})`));
  child.on('exit', (code) => {
    const detail = state.stderr.trim().split(/\r?\n/).find((line) => line.trim()) ?? '';
    fail(`PowerShell stopped (exit code ${code})${detail ? `: ${detail}` : ''}`);
  });
  return state;
}

function stop(state, force = false) {
  if (worker === state) worker = null;
  clearTimeout(state.idle);
  // Without stdin the script's loop ends and it lets go of Excel; a worker stuck in a call has to be killed
  if (force) state.child.kill();
  else state.child.stdin.end();
}

function request(op, args) {
  if (process.platform !== 'win32') return Promise.reject(new Error('reading from Excel needs Windows'));
  if (Date.now() < unavailableUntil) return Promise.reject(new Error('PowerShell could not be started'));
  worker ??= start();
  const state = worker;
  clearTimeout(state.idle);
  state.idle = setTimeout(() => stop(state), IDLE_MS);
  state.idle.unref();

  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error('Excel took too long to answer'));
      stop(state, true);
    }, TIMEOUT_MS);
    state.pending.set(id, { resolve, reject, timer });
    state.child.stdin.write(`${asciiJson({ id, op, ...args })}\n`);
  }).then((reply) => {
    if (reply.busy) throw new ExcelBusyError();
    if (reply.error) throw new Error(reply.error);
    return reply;
  });
}

/**
 * The workbook at this full path if it is open in Excel: { name, sheets: [{ name, hidden }] }; null when it isn't.
 * Throws ExcelBusyError while Excel refuses calls, and an Error when Excel can't be asked at all.
 */
export async function excelSheets(file) {
  const reply = await request('sheets', { path: file });
  return reply.open ? reply : null;
}

/**
 * A sheet of the workbook at this full path if it is open in Excel; null when it isn't. { found: false } when the
 * workbook has no such sheet, { hash, unchanged: true } when its hash is still `since`, else
 * { name, sheet, hash, top, left, xml, cf, cfPartial } (see excel.ps1). Without `colors`, the conditional-formatting
 * colours aren't read (`cf` is empty). Throws as excelSheets does.
 */
export async function excelSheet(file, sheet, since = null, colors = true) {
  const reply = await request('read', { path: file, sheet, since, colors });
  return reply.open ? reply : null;
}
