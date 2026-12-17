import { type Bar, type BrokerId, type ClientMessage, STREAM_PATH, type ServerMessage } from '@charting/shared';

type SubscribeMessage = Extract<ClientMessage, { type: 'subscribe' }>;

const MAX_RETRY_MS = 30_000;

/**
 * One WebSocket to backend-engine shared by every chart cell and broker. Subscriptions are
 * multiplexed by id, replayed after a reconnect (with backoff), and the socket opens lazily
 * on the first subscription.
 */
export class StreamClient {
    private readonly url: string;
    private readonly subscriptions = new Map<string, { message: SubscribeMessage; onBar: (bar: Bar) => void }>();
    private socket: WebSocket | null = null;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private attempt = 0;
    private nextId = 1;
    private closed = false;

    constructor(url = defaultStreamUrl()) {
        this.url = url;
    }

    subscribe(broker: BrokerId, ticker: string, timeframe: string, onBar: (bar: Bar) => void): () => void {
        const id = `s${this.nextId++}`;
        const message: SubscribeMessage = { type: 'subscribe', id, broker, ticker, timeframe };
        this.subscriptions.set(id, { message, onBar });
        this.send(message);
        return () => {
            if (this.subscriptions.delete(id)) {
                this.send({ type: 'unsubscribe', id }, false);
            }
        };
    }

    close(): void {
        this.closed = true;
        this.subscriptions.clear();
        clearTimeout(this.retryTimer);
        this.socket?.close();
        this.socket = null;
    }

    private send(message: ClientMessage, connectIfNeeded = true): void {
        if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify(message));
        } else if (connectIfNeeded) {
            this.connect();
        }
    }

    private connect(): void {
        if (this.closed || this.socket || this.retryTimer !== undefined) {
            return;
        }
        const socket = new WebSocket(this.url);
        this.socket = socket;
        socket.onopen = () => {
            this.attempt = 0;
            for (const { message } of this.subscriptions.values()) {
                socket.send(JSON.stringify(message));
            }
        };
        socket.onmessage = (event) => {
            const message = JSON.parse(String(event.data)) as ServerMessage;
            if (message.type === 'bar') {
                this.subscriptions.get(message.id)?.onBar(message.bar);
            } else {
                console.warn('[stream]', message.message);
            }
        };
        socket.onclose = () => {
            if (this.socket !== socket) return;
            this.socket = null;
            if (this.closed || this.subscriptions.size === 0) return;
            const delay = Math.min(1_000 * 2 ** this.attempt++, MAX_RETRY_MS);
            this.retryTimer = setTimeout(() => {
                this.retryTimer = undefined;
                this.connect();
            }, delay);
        };
    }
}

function defaultStreamUrl(): string {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${location.host}${STREAM_PATH}`;
}
