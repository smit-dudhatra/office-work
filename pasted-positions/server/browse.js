import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ParseError } from './parse.js';

// The Windows "Open" dialog, shown on the computer running the server by powershell/browse.ps1, for the full path of
// a file: a browser's own file picker never tells the page where the file is.

// Outside server/ for the same reason as excel.ps1 (see excel.js): running it would restart the API in `npm run dev`
const SCRIPT = fileURLToPath(new URL('../powershell/browse.ps1', import.meta.url));
let showing = false;

async function isFolder(dir) {
  try {
    return (await fs.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** Where the dialog starts: the folder of the path in the box, with that file selected, when the folder exists. */
async function startAt(start) {
  const text = String(start ?? '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
  if (!text || !path.isAbsolute(text)) return {};
  const full = path.resolve(text);
  if (await isFolder(full)) return { folder: full };
  const folder = path.dirname(full);
  return (await isFolder(folder)) ? { folder, fileName: path.basename(full) } : {};
}

/** POST /api/workbook/browse { start? } → { path } once a file is chosen, or { cancelled: true }. */
export async function browseHandler(req, res) {
  if (process.platform !== 'win32') throw new ParseError('The Browse dialog needs Windows. Paste the path instead.');
  if (showing) {
    return res.status(409).json({ error: 'The Open dialog is already showing. Look for it on the taskbar.' });
  }
  const { folder, fileName } = await startAt(req.body?.start);
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT];
  if (folder) args.push('-Folder', folder);
  if (fileName) args.push('-FileName', fileName);

  showing = true;
  const child = spawn('powershell.exe', args, { windowsHide: true });
  // The page went away (closed, reloaded): close its dialog too
  res.on('close', () => {
    if (!res.writableFinished) child.kill();
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });

  const code = await new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('exit', resolve);
  });
  showing = false;
  if (res.writableEnded || res.destroyed) return undefined;
  let reply = null;
  try {
    reply = JSON.parse(stdout.trim().split(/\r?\n/).pop());
  } catch {
    // Reported below
  }
  if (!reply) {
    const detail = stderr.trim().split(/\r?\n/).find((line) => line.trim()) ?? `exit code ${code}`;
    console.warn(`The Open dialog failed: ${detail}`);
    throw new ParseError('The Open dialog could not be shown. Paste the path instead.');
  }
  return res.json(reply.path ? { path: reply.path } : { cancelled: true });
}
