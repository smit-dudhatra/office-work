import fs from 'node:fs/promises';
import path from 'node:path';
import { ExcelBusyError, excelSheet, excelSheets } from './excel.js';
import { ACCEPTED_EXTENSIONS, ParseError, fileSheets, parseExcelXml, parseFileSheet } from './parse.js';

// A workbook opened by its path on this computer: read from Excel while it is open there (what's on screen, unsaved
// edits and conditional-formatting colours included), else from the saved file.

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const EXAMPLE = 'e.g. D:\\trades\\positions.xlsx';
// Tokens of reads from Excel, followed by its hash of what it read; reads of the file have `file:<mtime>:<size>`
const EXCEL_TOKEN = 'excel:';

/** The path as pasted, without the quotes Explorer's "Copy as path" adds. It must be a full path to a spreadsheet. */
export function cleanPath(input) {
  const text = String(input ?? '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
  if (!text) throw new ParseError(`Paste the full path of the Excel file, ${EXAMPLE}`);
  if (!path.isAbsolute(text)) throw new ParseError(`"${text}" is not a full path. Include the drive, ${EXAMPLE}`);
  const file = path.resolve(text);
  const ext = path.extname(file).toLowerCase();
  if (!ACCEPTED_EXTENSIONS.includes(ext)) {
    throw new ParseError(`"${path.basename(file)}" is not a spreadsheet. Use ${ACCEPTED_EXTENSIONS.join(', ')}.`);
  }
  return file;
}

function fileError(err, file) {
  switch (err.code) {
    case 'ENOENT':
      return new ParseError(`File not found: ${file}`);
    case 'EACCES':
    case 'EPERM':
      return new ParseError(`No permission to read ${file}`);
    case 'EBUSY':
      return new ParseError(`${path.basename(file)} is locked by another program. Try again in a moment.`);
    default:
      return new ParseError(`Could not read ${file} (${err.code ?? err.message})`);
  }
}

async function statFile(file) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch (err) {
    throw fileError(err, file);
  }
  if (!stat.isFile()) throw new ParseError(`${file} is a folder, not a file.`);
  if (stat.size > MAX_FILE_BYTES) throw new ParseError(`${path.basename(file)} is larger than 50 MB.`);
  return stat;
}

async function readFile(file) {
  try {
    return await fs.readFile(file);
  } catch (err) {
    throw fileError(err, file);
  }
}

// The last failure logged: the page reads every few seconds, so the same failure is logged once until it changes
let lastFailure = '';

/** Excel's answer, or null with a note on why the saved file is read instead. Busy is thrown when `rethrowBusy`. */
async function askExcel(ask, notes, rethrowBusy) {
  try {
    const answer = await ask();
    lastFailure = '';
    return answer;
  } catch (err) {
    if (err instanceof ExcelBusyError) {
      if (rethrowBusy) throw err;
      notes.push('Excel is busy (a cell is being edited or a dialog is open), so this is the saved file for now.');
    } else {
      if (err.message !== lastFailure) console.warn(`Reading from Excel failed: ${err.message}`);
      lastFailure = err.message;
      notes.push(`Could not read from Excel (${err.message}), so this is the saved file.`);
    }
    return null;
  }
}

/** POST /api/workbook/sheets { path } → { path, name, via: 'excel' | 'file', sheets: [{ name, hidden }], notes } */
export async function listSheets(input) {
  const file = cleanPath(input);
  const notes = [];
  const open = await askExcel(() => excelSheets(file), notes, false);
  if (open) return { path: file, name: open.name, via: 'excel', sheets: open.sheets, notes };
  await statFile(file);
  return { path: file, name: path.basename(file), via: 'file', sheets: fileSheets(await readFile(file), file), notes };
}

function noData(sheet, where) {
  return new ParseError(`Sheet "${sheet}" ${where} has no table: it needs a header row and at least one row below it.`);
}

/**
 * POST /api/workbook/read { path, sheet, since?, colors? } → { source, token, sheets: [table] }, or { source, token,
 * unchanged: true } when the sheet is as it was when `since` (a token from an earlier read) was given.
 * `colors: false` skips Excel's conditional-formatting colours, for a sheet read only for its values (a saved file's
 * fills cost nothing extra, so they still come).
 * source = { kind: 'path', path, name, sheet, via: 'excel' | 'file', readAt, modifiedAt? }.
 * While Excel is busy, a follow-up read (with `since`) throws ExcelBusyError; a first read falls back to the file.
 */
export async function readSheet({ path: input, sheet, since, colors } = {}) {
  const file = cleanPath(input);
  if (typeof sheet !== 'string' || !sheet) throw new ParseError('Choose a sheet to read.');
  const notes = [];
  const readAt = Date.now();

  // Excel compares its read with the last one itself, so an unchanged sheet isn't sent over
  const sinceHash = typeof since === 'string' && since.startsWith(EXCEL_TOKEN) ? since.slice(EXCEL_TOKEN.length) : null;
  const live = await askExcel(() => excelSheet(file, sheet, sinceHash, colors !== false), notes, Boolean(since));
  if (live) {
    if (!live.found) {
      throw new ParseError(`There is no sheet "${sheet}" in ${path.basename(file)}. Choose another sheet.`);
    }
    const source = { kind: 'path', path: file, name: live.name, sheet: live.sheet, via: 'excel', readAt };
    const token = EXCEL_TOKEN + live.hash;
    // A restarted worker has no last read to compare with, so it sends the sheet again
    if (live.unchanged || since === token) return { source, token, unchanged: true };
    const table = parseExcelXml(live.xml, live.sheet, { blocks: live.cf, top: live.top, left: live.left });
    if (!table) throw noData(live.sheet, `in ${live.name}`);
    if (live.cfPartial) {
      table.notes.push('Some conditional-formatting colours are not shown: the sheet has too many to read in time.');
    }
    return { source, token, sheets: [table] };
  }

  const stat = await statFile(file);
  const source = {
    kind: 'path', path: file, name: path.basename(file), sheet, via: 'file', readAt, modifiedAt: stat.mtimeMs,
  };
  const token = `file:${stat.mtimeMs}:${stat.size}`;
  if (since === token) return { source, token, unchanged: true };
  const table = parseFileSheet(await readFile(file), file, sheet);
  if (!table) throw noData(sheet, `in ${path.basename(file)}`);
  table.notes.unshift(...notes);
  return { source, token, sheets: [table] };
}
