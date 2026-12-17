import { STREAM_PATH, type ServerMessage, parseClientMessage, parseTimeframe } from '@charting/shared';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import type { LiveHub } from '../live.ts';
import type { BrokerRegistry } from '../registry.ts';

/** Per browser connection; a workspace with 8 cells and a few indicator series stays far below. */
const MAX_SUBSCRIPTIONS = 200;
/** Skip updates to a client that is not reading: bars are idempotent, the next one supersedes. */
const MAX_BUFFERED_BYTES = 1_000_000;

export interface StreamDeps {
    registry: BrokerRegistry;
    live: LiveHub;
}

/**
 * `GET /api/stream` (WebSocket). The browser sends `subscribe` / `unsubscribe` (see shared
 * protocol.ts); the server pushes `bar` updates per subscription id. Everything a connection
 * subscribed to is released when it closes.
 */
export function registerStreamRoute(app: FastifyInstance, deps: StreamDeps): void {
    app.get(STREAM_PATH, { websocket: true }, (socket: WebSocket) => {
        const subscriptions = new Map<string, () => void>();
        const send = (message: ServerMessage): void => {
            if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < MAX_BUFFERED_BYTES) {
                socket.send(JSON.stringify(message));
            }
        };

        socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
            if (isBinary) {
                return;
            }
            const message = parseClientMessage(data.toString());
            if (!message) {
                send({ type: 'error', message: 'Malformed message' });
                return;
            }
            subscriptions.get(message.id)?.();
            subscriptions.delete(message.id);
            if (message.type === 'unsubscribe') {
                return;
            }
            const { id, broker, ticker, timeframe } = message;
            const ready = deps.registry.ready(broker);
            const inst = ready?.catalog.get(ticker);
            const tf = parseTimeframe(timeframe);
            if (!ready || !inst || !tf) {
                const reason = !ready ? `broker "${broker}" is not ready` : !inst ? `unknown ticker "${ticker}"` : `unsupported timeframe "${timeframe}"`;
                send({ type: 'error', id, message: `Cannot stream: ${reason}` });
                return;
            }
            if (subscriptions.size >= MAX_SUBSCRIPTIONS) {
                send({ type: 'error', id, message: `Too many subscriptions (max ${MAX_SUBSCRIPTIONS})` });
                return;
            }
            subscriptions.set(id, deps.live.subscribe(ready.adapter, inst, tf, (bar) => send({ type: 'bar', id, bar })));
        });

        socket.on('close', () => {
            for (const release of subscriptions.values()) {
                release();
            }
            subscriptions.clear();
        });
    });
}
