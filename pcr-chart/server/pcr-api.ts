/**
 * Vite plugin that serves the NIFTY PCR JSON written by angel_nifty_oi.py.
 *
 *   GET /api/days                     -> DaysResponse (dates that have a file, newest first)
 *   GET /api/stream?date=today|YYYY-MM-DD
 *                                     -> Server-Sent Events; one `pcr` event (PcrPayload)
 *                                        immediately and again whenever the file changes
 *
 * The file is only ever read. Change detection polls mtime + size (the collector replaces the
 * file atomically with os.replace, so a changed signature always means a complete file).
 * "today" is re-resolved on every poll, so the stream rolls over at IST midnight by itself.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Connect, Plugin } from 'vite';
import type { DaysResponse, PcrPayload, Snapshot } from '../src/pcr-types';

export interface PcrApiOptions {
    /** Base path used by angel_nifty_oi.py, e.g. D:/office-work/oi_data/nifty_pcr.json. */
    baseFile: string;
    /** File polling interval in milliseconds. */
    pollMs: number;
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HAS_OFFSET = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

const pad2 = (value: number): string => String(value).padStart(2, '0');

function istToday(): string {
    return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidIsoDate(value: string): boolean {
    const match = ISO_DATE.exec(value);
    if (!match) {
        return false;
    }
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const probe = new Date(Date.UTC(year, month - 1, day));
    return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

function fileName(baseFile: string): string {
    const name = path.basename(baseFile);
    return path.extname(name) ? name : `${name}.json`;
}

/** oi_data/nifty_pcr.json -> oi_data/2026/10 - October/05 - Monday/nifty_pcr.json (same as the Python tools). */
function datedPath(baseFile: string, isoDate: string): string {
    const [year, month, day] = isoDate.split('-').map(Number);
    const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
    return path.join(path.dirname(baseFile), String(year), `${pad2(month)} - ${MONTHS[month - 1]}`,
        `${pad2(day)} - ${weekday}`, fileName(baseFile));
}

function toFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }
    return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Mirrors parse_snapshots() in nifty_pcr_chart.py: malformed snapshots and strike rows are
 * skipped, a null PCR is kept as a gap. Duplicate timestamps keep the last one (the chart
 * needs unique times). Timestamps without an offset are treated as IST.
 */
export function parseSnapshots(raw: unknown): Snapshot[] {
    if (!Array.isArray(raw)) {
        throw new Error('JSON root must be an array');
    }
    const byTime = new Map<number, Snapshot>();
    for (const snapshot of raw) {
        if (!isRecord(snapshot) || !Array.isArray(snapshot.strikes)) {
            continue;
        }
        const stamp = String(snapshot.timestamp ?? '');
        const ms = Date.parse(HAS_OFFSET.test(stamp) ? stamp : `${stamp}+05:30`);
        const atm = toFiniteNumber(snapshot.atm_strike);
        if (!Number.isFinite(ms) || atm === null) {
            continue;
        }
        const values = new Map<number, number | null>();
        for (const record of snapshot.strikes) {
            if (!isRecord(record)) {
                continue;
            }
            const strike = toFiniteNumber(record.strike);
            if (strike === null) {
                continue;
            }
            if (record.pcr === null || record.pcr === undefined) {
                values.set(strike, null);
                continue;
            }
            const pcr = toFiniteNumber(record.pcr);
            if (pcr !== null) {
                values.set(strike, pcr);
            }
        }
        const t = Math.floor(ms / 1000);
        byTime.set(t, { t, atm, s: [...values] });
    }
    return [...byTime.values()].sort((a, b) => a.t - b.t);
}

async function listDays(baseFile: string): Promise<string[]> {
    const root = path.dirname(baseFile);
    const name = fileName(baseFile);
    const subfolders = async (folder: string, pattern: RegExp): Promise<string[]> => {
        try {
            const entries = await readdir(folder, { withFileTypes: true });
            return entries.filter((entry) => entry.isDirectory() && pattern.test(entry.name))
                .map((entry) => entry.name);
        } catch {
            return [];
        }
    };
    const days: string[] = [];
    for (const year of await subfolders(root, /^\d{4}$/)) {
        for (const month of await subfolders(path.join(root, year), /^\d{2} - /)) {
            for (const day of await subfolders(path.join(root, year, month), /^\d{2} - /)) {
                const iso = `${year}-${month.slice(0, 2)}-${day.slice(0, 2)}`;
                try {
                    if (isValidIsoDate(iso) && (await stat(path.join(root, year, month, day, name))).isFile()) {
                        days.push(iso);
                    }
                } catch {
                    // No JSON in this folder.
                }
            }
        }
    }
    return days.sort().reverse();
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
}

function streamPcr(req: IncomingMessage, res: ServerResponse, options: PcrApiOptions, dateParam: string): void {
    const live = dateParam === 'today';
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');

    const displayRoot = path.dirname(path.dirname(options.baseFile));
    let signature = '';
    let busy = false;
    let closed = false;

    const send = (payload: PcrPayload): void => {
        if (!closed) {
            res.write(`event: pcr\ndata: ${JSON.stringify(payload)}\n\n`);
        }
    };

    const tick = async (): Promise<void> => {
        if (busy || closed) {
            return;
        }
        busy = true;
        try {
            const date = live ? istToday() : dateParam;
            const file = datedPath(options.baseFile, date);
            const base = { date, live, path: path.relative(displayRoot, file).replaceAll('\\', '/') };
            let next: string;
            try {
                const info = await stat(file);
                next = `${file}|${info.mtimeMs}|${info.size}`;
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
                next = `${file}|${code}`;
                if (next !== signature) {
                    signature = next;
                    send(code === 'ENOENT'
                        ? { ...base, status: 'missing', snapshots: [] }
                        : { ...base, status: 'error', error: code, snapshots: [] });
                }
                return;
            }
            if (next === signature) {
                return;
            }
            // Like the Python viewer: remember the signature before reading, so a file that
            // fails to parse is reported once and retried only after it changes again.
            signature = next;
            try {
                const snapshots = parseSnapshots(JSON.parse(await readFile(file, 'utf-8')));
                send({ ...base, status: 'ok', snapshots });
            } catch (error) {
                const reason = error instanceof SyntaxError ? 'invalid JSON' : (error as Error).message;
                send({ ...base, status: 'error', error: reason, snapshots: [] });
            }
        } finally {
            busy = false;
        }
    };

    const poll = setInterval(() => void tick(), options.pollMs);
    const heartbeat = setInterval(() => !closed && res.write(': ping\n\n'), 15000);
    req.on('close', () => {
        closed = true;
        clearInterval(poll);
        clearInterval(heartbeat);
    });
    void tick();
}

export function pcrApi(options: PcrApiOptions): Plugin {
    const middleware: Connect.NextHandleFunction = (req, res, next) => {
        if (!req.url?.startsWith('/api/')) {
            next();
            return;
        }
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/api/days') {
            listDays(options.baseFile)
                .then((days) => sendJson(res, 200, { today: istToday(), days } satisfies DaysResponse))
                .catch((error: Error) => sendJson(res, 500, { error: error.message }));
            return;
        }
        if (url.pathname === '/api/stream') {
            const date = url.searchParams.get('date') ?? 'today';
            if (date !== 'today' && !isValidIsoDate(date)) {
                sendJson(res, 400, { error: 'date must be "today" or YYYY-MM-DD' });
                return;
            }
            streamPcr(req, res, options, date);
            return;
        }
        sendJson(res, 404, { error: 'not found' });
    };

    return {
        name: 'pcr-api',
        configureServer(server) {
            server.middlewares.use(middleware);
            server.config.logger.info(`  PCR data: ${datedPath(options.baseFile, istToday())}`);
        },
        configurePreviewServer(server) {
            server.middlewares.use(middleware);
        },
    };
}
