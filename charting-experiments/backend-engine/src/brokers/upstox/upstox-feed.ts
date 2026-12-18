import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';
import WebSocket from 'ws';
import type { Instrument } from '../../instruments/instrument.ts';
import { UpstreamError, requestJson } from '../../lib/http.ts';
import type { Logger } from '../../lib/logger.ts';
import { SocketFeed } from '../socket-feed.ts';
import type { Tick } from '../types.ts';

const AUTHORIZE_URL = 'https://api.upstox.com/v3/feed/market-data-feed/authorize';

/** Upstox's published V3 schema, copied from upstox-js-sdk (MIT). */
const root = protobuf.loadSync(fileURLToPath(new URL('./MarketDataFeedV3.proto', import.meta.url)));
const FeedResponse = root.lookupType('com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse');

interface Ltpc {
    ltp?: number;
    ltt?: number;
}

interface DecodedFeed {
    ltpc?: Ltpc;
    fullFeed?: {
        marketFF?: { ltpc?: Ltpc; vtt?: number };
        indexFF?: { ltpc?: Ltpc };
    };
    firstLevelWithGreeks?: { ltpc?: Ltpc; vtt?: number };
}

/** Decode one binary V3 frame into ticks by instrument key. Exported for tests. */
export function decodeUpstoxFrame(data: Uint8Array): Map<string, Tick> {
    const message = FeedResponse.toObject(FeedResponse.decode(data), { longs: Number, defaults: false }) as {
        feeds?: Record<string, DecodedFeed>;
    };
    const ticks = new Map<string, Tick>();
    for (const [key, feed] of Object.entries(message.feeds ?? {})) {
        const market = feed.fullFeed?.marketFF ?? feed.firstLevelWithGreeks;
        const ltpc = market?.ltpc ?? feed.fullFeed?.indexFF?.ltpc ?? feed.ltpc;
        if (!ltpc?.ltp || ltpc.ltp <= 0) {
            continue;
        }
        const tick: Tick = { time: ltpc.ltt && ltpc.ltt > 0 ? ltpc.ltt : Date.now(), price: ltpc.ltp };
        if (market?.vtt !== undefined) {
            tick.dayVolume = market.vtt;
        }
        ticks.set(key, tick);
    }
    return ticks;
}

/**
 * Upstox Market Data Feed V3: authorize over REST for a one-time wss URL, then subscribe with
 * BINARY JSON frames in `full` mode (it carries `vtt`, the day's volume). Frames are protobuf.
 */
export class UpstoxFeed extends SocketFeed {
    private readonly token: () => string;

    constructor(token: () => string, log: Logger) {
        super(log);
        this.token = token;
    }

    protected async openSocket(): Promise<WebSocket> {
        const { status, body } = await requestJson(AUTHORIZE_URL, { headers: { Authorization: `Bearer ${this.token()}` } });
        const url = (body as { data?: { authorized_redirect_uri?: string } } | null)?.data?.authorized_redirect_uri;
        if (status !== 200 || !url) {
            throw new UpstreamError(`Upstox feed authorization failed (HTTP ${status})`, { status, retryable: status >= 500 });
        }
        return new WebSocket(url, { followRedirects: true });
    }

    protected sendSubscribe(socket: WebSocket, instruments: Instrument[]): void {
        socket.send(frame('sub', instruments), { binary: true });
    }

    protected sendUnsubscribe(socket: WebSocket, instruments: Instrument[]): void {
        socket.send(frame('unsub', instruments), { binary: true });
    }

    protected handleMessage(data: Buffer, isBinary: boolean): void {
        if (!isBinary) {
            return;
        }
        for (const [key, tick] of decodeUpstoxFrame(data)) {
            this.emit(key, tick);
        }
    }
}

function frame(method: 'sub' | 'unsub', instruments: Instrument[]): Buffer {
    return Buffer.from(JSON.stringify({
        guid: randomUUID(),
        method,
        data: { mode: 'full', instrumentKeys: instruments.map((i) => i.brokerKey) },
    }));
}
