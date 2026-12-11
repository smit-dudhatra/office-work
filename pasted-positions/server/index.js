import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { AngelError, login } from './angel.js';
import { refreshDaily, streamDaily } from './daily.js';
import { refreshGreeks, streamGreeks } from './greeks.js';
import { EXPIRY_RE, niftyLotSizes } from './instruments.js';
import { MarginError, marginHandler } from './margin.js';
import { refreshOi, streamOi } from './oi.js';
import { ParseError, parseFile, parseText } from './parse.js';
import { reconnect } from './feed.js';
import { ExcelBusyError } from './excel.js';
import { listSheets, readSheet } from './workbook.js';
import { browseHandler } from './browse.js';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(APP_DIR, 'dist');

// Angel One credentials: this app's .env, else the one in the folder above (shared with the Python scripts).
// Variables already set in the environment win.
for (const file of [path.join(APP_DIR, '.env'), path.join(APP_DIR, '../.env')]) {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

const PORT = Number(process.env.PORT) || 5050;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  defParamCharset: 'utf8',
});

/** Only requests from this computer: an Angel login attempt counts against the account, and paths are its files. */
function localOnly(message) {
  return (req, res, next) => (LOOPBACK.has(req.socket.remoteAddress) ? next() : res.status(403).json({ error: message }));
}

app.post('/api/parse/text', express.json({ limit: '10mb' }), (req, res) => {
  const { text, html } = req.body ?? {};
  if (typeof text !== 'string' || !text.trim()) {
    throw new ParseError('Nothing to parse: the pasted text is empty.');
  }
  res.json(parseText(text, typeof html === 'string' ? html : undefined));
});

app.post('/api/parse/file', upload.single('file'), (req, res) => {
  if (!req.file) throw new ParseError('No file received.');
  res.json(parseFile(req.file.buffer, req.file.originalname));
});

app.get('/api/greeks/stream', streamGreeks);
app.get('/api/daily/stream', streamDaily);
app.get('/api/oi/stream', streamOi);
app.post('/api/margin', express.json({ limit: '1mb' }), marginHandler);

// An Excel file on this computer by its path: its sheets, then one of them (from Excel while it's open there)
const fromThisComputer = localOnly('Files can only be opened by path from the computer running the server.');
app.post('/api/workbook/sheets', fromThisComputer, express.json(), async (req, res) => {
  res.json(await listSheets(req.body?.path));
});
app.post('/api/workbook/read', fromThisComputer, express.json(), async (req, res) => {
  res.json(await readSheet(req.body ?? {}));
});
// The Windows "Open" dialog on this computer, for the full path of a file
app.post('/api/workbook/browse', fromThisComputer, express.json(), browseHandler);

// Lot sizes of NIFTY options by expiry, for sheets without a Lot Size column: ?expiries=27OCT2026,03NOV2026
app.get('/api/lot-sizes', async (req, res) => {
  const expiries = String(req.query.expiries ?? '').toUpperCase().split(',').filter((expiry) => EXPIRY_RE.test(expiry));
  const lotSize = await niftyLotSizes();
  res.json(Object.fromEntries(expiries.slice(0, 20).map((expiry) => [expiry, lotSize(expiry) ?? null])));
});

// Failed logins count against the Angel account, so only accept them from this computer
const loginHere = localOnly('Log in from the computer running the server.');
app.post('/api/angel/login', loginHere, express.json(), async (req, res) => {
  await login(String(req.body?.totp ?? '').trim());
  reconnect();
  refreshGreeks();
  refreshDaily();
  refreshOi();
  res.json({ ok: true });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: `No such endpoint: ${req.method} ${req.originalUrl}` });
});

// After `npm run build`, serve the React app from the same port
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.use((err, req, res, _next) => {
  if (err instanceof ParseError) return res.status(400).json({ error: err.message });
  if (err instanceof ExcelBusyError) return res.status(409).json({ error: err.message, busy: true });
  if (err instanceof MarginError) return res.status(err.status).json({ error: err.message });
  if (err instanceof AngelError) return res.status(err.code === 'NETWORK' ? 502 : 400).json({ error: err.message });
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 10 MB.' : err.message;
    return res.status(400).json({ error: message });
  }
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Pasted data is larger than 10 MB.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong while parsing the data.' });
});

app.listen(PORT, () => {
  console.log(`pasted-positions API listening on http://localhost:${PORT}`);
});
