import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { istDateKey } from '@charting/shared';
import { describe } from './http.ts';
import type { Logger } from './logger.ts';

/**
 * Download `url` to `file` at most once per IST day (broker instrument masters are rebuilt
 * each morning). A failed refresh falls back to yesterday's copy with a warning.
 */
export async function cachedDownload(url: string, file: string, log: Logger, timeoutMs = 180_000): Promise<Buffer> {
    const existing = await stat(file).catch(() => null);
    if (existing && istDateKey(existing.mtimeMs) === istDateKey(Date.now())) {
        return readFile(file);
    }
    try {
        log.info({ url }, 'downloading instrument master');
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const data = Buffer.from(await response.arrayBuffer());
        await mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.part`;
        await writeFile(temp, data);
        await rename(temp, file);
        log.info({ file, bytes: data.length }, 'instrument master saved');
        return data;
    } catch (error) {
        if (existing) {
            log.warn({ url, err: describe(error) }, 'instrument master refresh failed; using the previous copy');
            return readFile(file);
        }
        throw new Error(`Could not download ${url}: ${describe(error)}`, { cause: error });
    }
}
