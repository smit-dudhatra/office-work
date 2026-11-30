/** Wire format shared by the Vite API plugin (server/) and the browser chart (src/). */

/** One minute snapshot. `t` is epoch seconds (UTC); `s` holds [strike, pcr|null] pairs. */
export interface Snapshot {
    t: number;
    atm: number;
    s: Array<[number, number | null]>;
}

export type FileStatus = 'ok' | 'missing' | 'error';

export interface PcrPayload {
    /** Trading date being watched (YYYY-MM-DD, IST). */
    date: string;
    /** True when the stream follows "today" and rolls over at IST midnight. */
    live: boolean;
    /** Path of the watched JSON file, relative to the data folder's parent. */
    path: string;
    status: FileStatus;
    /** Present when status is 'error'; the client keeps its previous data in that case. */
    error?: string;
    snapshots: Snapshot[];
}

export interface DaysResponse {
    today: string;
    /** Dates that have a JSON file, newest first. */
    days: string[];
}
