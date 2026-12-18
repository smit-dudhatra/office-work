import WebSocket from 'ws';
import type { Instrument } from '../../instruments/instrument.ts';
import type { Logger } from '../../lib/logger.ts';
import { SocketFeed } from '../socket-feed.ts';
import type { Tick } from '../types.ts';
import type { AngelSession } from './angel-session.ts';

const WS_URL = 'wss://smartapisocket.angelone.in/smart-stream';
/** SmartStream exchange types by Angel segment. */
const EXCHANGE_TYPE: Record<string, number> = { NSE: 1, NFO: 2, BSE: 3, BFO: 4, MCX: 5 };
const SEGMENT_BY_TYPE = new Map(Object.entries(EXCHANGE_TYPE).map(([segment, type]) => [type, segment]));
/** Mode 2 (QUOTE) carries the day's traded volume; mode 1 (LTP) does not. */
const QUOTE_MODE = 2;
const LTP_MODE = 1;

export interface AngelPacket {
    mode: number;
    brokerKey: string;
    tick: Tick;
}

/**
 * Decode one SmartStream v2 binary packet (little-endian). Prices are int64 paise.
 * Layout: 0 mode (u8), 1 exchange type (u8), 2..27 token (NUL-terminated ASCII),
 * 27 sequence (i64), 35 exchange time ms (i64), 43 LTP (i64); QUOTE adds 67 day volume (i64).
 * Exported for tests.
 */
export function decodeAngelPacket(data: Buffer): AngelPacket | null {
    if (data.length < 51) {
        return null;
    }
    const mode = data.readUInt8(0);
    const segment = SEGMENT_BY_TYPE.get(data.readUInt8(1));
    const end = data.indexOf(0, 2);
    const token = data.toString('ascii', 2, end === -1 || end > 27 ? 27 : end);
    if (!segment || !token) {
        return null;
    }
    const time = Number(data.readBigInt64LE(35));
    const price = Number(data.readBigInt64LE(43)) / 100;
    if (!(price > 0)) {
        return null;
    }
    const tick: Tick = { time: time > 0 ? time : Date.now(), price };
    if (mode >= QUOTE_MODE && data.length >= 75) {
        tick.dayVolume = Number(data.readBigInt64LE(67));
    }
    return { mode, brokerKey: `${segment}|${token}`, tick };
}

/**
 * Angel One SmartStream v2: headers carry the session; JSON text frames subscribe; binary frames
 * carry ticks; the client sends a text `ping` every 10 s and gets `pong` back.
 */
export class AngelFeed extends SocketFeed {
    private readonly session: AngelSession;

    constructor(session: AngelSession, log: Logger) {
        super(log);
        this.session = session;
        this.textHeartbeat = { message: 'ping', intervalMs: 10_000 };
    }

    protected async openSocket(): Promise<WebSocket> {
        const creds = await this.session.feedCredentials();
        return new WebSocket(WS_URL, {
            headers: {
                Authorization: `Bearer ${creds.jwt}`,
                'x-api-key': creds.apiKey,
                'x-client-code': creds.clientCode,
                'x-feed-token': creds.feedToken,
            },
        });
    }

    protected sendSubscribe(socket: WebSocket, instruments: Instrument[]): void {
        socket.send(request(1, instruments));
    }

    protected sendUnsubscribe(socket: WebSocket, instruments: Instrument[]): void {
        socket.send(request(0, instruments));
    }

    protected handleMessage(data: Buffer, isBinary: boolean): void {
        if (!isBinary) {
            const text = data.toString('utf8');
            if (text !== 'pong') {
                this.log.warn({ message: text.slice(0, 200) }, 'Angel One feed message');
            }
            return;
        }
        const packet = decodeAngelPacket(data);
        if (packet && packet.mode >= LTP_MODE) {
            this.emit(packet.brokerKey, packet.tick);
        }
    }
}

function request(action: 0 | 1, instruments: Instrument[]): string {
    const tokens = new Map<number, string[]>();
    for (const inst of instruments) {
        const [segment = '', token = ''] = inst.brokerKey.split('|');
        const type = EXCHANGE_TYPE[segment];
        if (type !== undefined && token) {
            tokens.set(type, [...(tokens.get(type) ?? []), token]);
        }
    }
    return JSON.stringify({
        correlationID: 'velachart1',
        action,
        params: {
            mode: QUOTE_MODE,
            tokenList: [...tokens].map(([exchangeType, list]) => ({ exchangeType, tokens: list })),
        },
    });
}
