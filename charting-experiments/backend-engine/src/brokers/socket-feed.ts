import type { FeedState } from '@charting/shared';
import WebSocket, { type RawData } from 'ws';
import type { Instrument } from '../instruments/instrument.ts';
import { describe } from '../lib/http.ts';
import type { Logger } from '../lib/logger.ts';
import type { Tick, TickFeed, TickListener } from './types.ts';

interface Entry {
    instrument: Instrument;
    listeners: Set<TickListener>;
}

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
const PING_INTERVAL_MS = 20_000;
const IDLE_CLOSE_MS = 30_000;

/**
 * A broker tick feed over one WebSocket, shared by every chart subscription.
 *
 * Handles what both brokers need: connecting only while something is subscribed, ref-counted
 * subscriptions per instrument, resubscribing after a reconnect, exponential backoff,
 * dead-connection detection (protocol ping/pong), an optional text heartbeat, and closing the
 * socket after a quiet spell (Upstox allows only 2 feed connections per user).
 * Subclasses supply the broker protocol.
 */
export abstract class SocketFeed implements TickFeed {
    state: FeedState = 'idle';
    protected readonly log: Logger;
    /** A text frame the broker wants periodically (Angel: `ping` every 10 s). */
    protected textHeartbeat: { message: string; intervalMs: number } | null = null;

    private readonly entries = new Map<string, Entry>();
    private socket: WebSocket | null = null;
    private connecting = false;
    private attempt = 0;
    private alive = false;
    private closed = false;
    private retryTimer: NodeJS.Timeout | null = null;
    private idleTimer: NodeJS.Timeout | null = null;
    private pingTimer: NodeJS.Timeout | null = null;
    private heartbeatTimer: NodeJS.Timeout | null = null;

    constructor(log: Logger) {
        this.log = log;
    }

    /** Create the socket (authorizing first if needed). Called again for every reconnect. */
    protected abstract openSocket(): Promise<WebSocket>;
    protected abstract sendSubscribe(socket: WebSocket, instruments: Instrument[]): void;
    protected abstract sendUnsubscribe(socket: WebSocket, instruments: Instrument[]): void;
    /** Decode one frame and call `emit` for every tick in it. */
    protected abstract handleMessage(data: Buffer, isBinary: boolean): void;

    subscribe(instrument: Instrument, listener: TickListener): () => void {
        if (this.closed) {
            return () => {};
        }
        let entry = this.entries.get(instrument.brokerKey);
        if (!entry) {
            entry = { instrument, listeners: new Set() };
            this.entries.set(instrument.brokerKey, entry);
            this.whenOpen((socket) => this.sendSubscribe(socket, [instrument]));
        }
        entry.listeners.add(listener);
        this.clearTimer('idleTimer');
        this.ensureConnected();

        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            const current = this.entries.get(instrument.brokerKey);
            if (!current) {
                return;
            }
            current.listeners.delete(listener);
            if (current.listeners.size > 0) {
                return;
            }
            this.entries.delete(instrument.brokerKey);
            this.whenOpen((socket) => this.sendUnsubscribe(socket, [instrument]));
            if (this.entries.size === 0) {
                this.idleTimer = setTimeout(() => this.disconnect('idle'), IDLE_CLOSE_MS);
            }
        };
    }

    close(): void {
        this.closed = true;
        this.entries.clear();
        this.disconnect('idle');
        this.clearTimer('retryTimer');
    }

    protected emit(brokerKey: string, tick: Tick): void {
        const entry = this.entries.get(brokerKey);
        if (!entry) {
            return;
        }
        for (const listener of entry.listeners) {
            try {
                listener(tick);
            } catch (error) {
                this.log.error({ err: describe(error), brokerKey }, 'tick listener failed');
            }
        }
    }

    private ensureConnected(): void {
        if (this.closed || this.socket || this.connecting || this.retryTimer || this.entries.size === 0) {
            return;
        }
        this.connecting = true;
        this.state = this.attempt === 0 ? 'connecting' : 'reconnecting';
        this.openSocket().then(
            (socket) => {
                this.connecting = false;
                if (this.closed || this.entries.size === 0) {
                    socket.terminate();
                    this.state = 'idle';
                    return;
                }
                this.attach(socket);
            },
            (error: unknown) => {
                this.connecting = false;
                this.log.warn({ err: describe(error) }, 'feed connection failed');
                this.scheduleReconnect();
            },
        );
    }

    private attach(socket: WebSocket): void {
        this.socket = socket;
        socket.on('open', () => {
            this.state = 'connected';
            this.attempt = 0;
            this.alive = true;
            this.log.info({ instruments: this.entries.size }, 'feed connected');
            const instruments = [...this.entries.values()].map((e) => e.instrument);
            if (instruments.length > 0) {
                this.trySend(socket, () => this.sendSubscribe(socket, instruments));
            }
            this.pingTimer = setInterval(() => this.checkAlive(socket), PING_INTERVAL_MS);
            if (this.textHeartbeat) {
                const { message, intervalMs } = this.textHeartbeat;
                this.heartbeatTimer = setInterval(() => this.trySend(socket, () => socket.send(message)), intervalMs);
            }
        });
        socket.on('message', (data: RawData, isBinary: boolean) => {
            this.alive = true;
            try {
                this.handleMessage(toBuffer(data), isBinary);
            } catch (error) {
                this.log.warn({ err: describe(error) }, 'could not decode a feed frame');
            }
        });
        socket.on('pong', () => {
            this.alive = true;
        });
        socket.on('error', (error) => {
            this.log.warn({ err: describe(error) }, 'feed socket error');
        });
        socket.on('close', (code) => {
            if (this.socket !== socket) {
                return;
            }
            this.socket = null;
            this.clearTimer('pingTimer');
            this.clearTimer('heartbeatTimer');
            if (this.closed || this.entries.size === 0) {
                this.state = 'idle';
                return;
            }
            this.log.warn({ code }, 'feed disconnected');
            this.scheduleReconnect();
        });
    }

    private checkAlive(socket: WebSocket): void {
        if (!this.alive) {
            this.log.warn('feed went silent; reconnecting');
            socket.terminate();
            return;
        }
        this.alive = false;
        this.trySend(socket, () => socket.ping());
    }

    private scheduleReconnect(): void {
        if (this.closed || this.entries.size === 0) {
            this.state = 'idle';
            return;
        }
        const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 60_000;
        this.attempt++;
        this.state = 'reconnecting';
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.ensureConnected();
        }, delay);
    }

    private disconnect(reason: 'idle'): void {
        this.clearTimer('idleTimer');
        const socket = this.socket;
        if (socket) {
            this.socket = null;
            this.clearTimer('pingTimer');
            this.clearTimer('heartbeatTimer');
            socket.close();
            this.log.info({ reason }, 'feed closed');
        }
        this.state = 'idle';
    }

    private whenOpen(action: (socket: WebSocket) => void): void {
        const socket = this.socket;
        if (socket && socket.readyState === WebSocket.OPEN) {
            this.trySend(socket, () => action(socket));
        }
    }

    private trySend(socket: WebSocket, send: () => void): void {
        if (socket.readyState !== WebSocket.OPEN) {
            return;
        }
        try {
            send();
        } catch (error) {
            this.log.warn({ err: describe(error) }, 'feed send failed');
        }
    }

    private clearTimer(name: 'retryTimer' | 'idleTimer' | 'pingTimer' | 'heartbeatTimer'): void {
        const timer = this[name];
        if (timer) {
            clearTimeout(timer);
            clearInterval(timer);
            this[name] = null;
        }
    }
}

function toBuffer(data: RawData): Buffer {
    if (Buffer.isBuffer(data)) {
        return data;
    }
    return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}
