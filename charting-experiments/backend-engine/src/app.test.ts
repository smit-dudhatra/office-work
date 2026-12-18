import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { type ApiError, type HealthResponse, type ServerMessage, istTime } from '@charting/shared';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { sleep } from './lib/http.ts';
import { FakeBroker } from './testing/fake-broker.ts';

const TO = istTime('2025-12-17', 15 * 60 + 29);

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error('timed out');
        await sleep(20);
    }
}

describe('HTTP API and stream', () => {
    const broker = new FakeBroker();
    let app: FastifyInstance;
    const get = async <T>(url: string) => {
        const res = await app.inject({ method: 'GET', url });
        return { status: res.statusCode, body: res.json<T>() };
    };

    before(async () => {
        app = await buildApp(loadConfig({ BROKERS: 'fake' }), { adapters: [broker], logger: false });
        await waitFor(async () => (await get<HealthResponse>('/api/health')).body.brokers[0]?.state === 'ready');
    });
    after(() => app.close());

    it('reports broker health', async () => {
        const { body } = await get<HealthResponse>('/api/health');
        assert.deepEqual(body.brokers, [{ id: 'fake', displayName: 'Fake', state: 'ready', instruments: 2, listed: 2, feed: 'idle' }]);
    });

    it('lists symbols and describes one (case-insensitive)', async () => {
        const list = await get<unknown[]>('/api/brokers/fake/symbols');
        assert.deepEqual(list.body, [
            { ticker: 'NIFTY', exchange: 'NSE', kind: 'index', description: 'Nifty 50' },
            { ticker: 'RELIANCE', exchange: 'NSE', kind: 'equity', description: 'Reliance' },
        ]);
        const one = await get('/api/brokers/fake/symbols/reliance');
        assert.deepEqual(one.body, {
            ticker: 'RELIANCE', exchange: 'NSE', kind: 'equity', description: 'Reliance', tickSize: 0.1, lotSize: 1,
            currency: 'INR', timezone: 'Asia/Kolkata', session: '0915-1530', hasVolume: true,
        });
    });

    it('serves bars', async () => {
        const { status, body } = await get<Array<{ time: number }>>(`/api/brokers/fake/bars?ticker=NIFTY&timeframe=15&to=${TO}&limit=3`);
        assert.equal(status, 200);
        assert.deepEqual(body.map((b) => b.time), [14 * 60 + 45, 15 * 60, 15 * 60 + 15].map((m) => istTime('2025-12-17', m)));
    });

    it('answers errors with a code', async () => {
        const cases: Array<[string, number, ApiError['code']]> = [
            ['/api/brokers/fake/bars?ticker=NIFTY&timeframe=2D', 422, 'unsupported_timeframe'],
            ['/api/brokers/fake/bars?ticker=NOPE&timeframe=5', 404, 'unknown_symbol'],
            ['/api/brokers/nope/symbols', 404, 'unknown_broker'],
            ['/api/brokers/fake/bars?ticker=NIFTY', 400, 'bad_request'],
            ['/api/brokers/fake/bars?ticker=NIFTY&timeframe=5&limit=0', 400, 'bad_request'],
        ];
        for (const [url, status, code] of cases) {
            const res = await get<ApiError>(url);
            assert.equal(res.status, status, url);
            assert.equal(res.body.code, code, url);
        }
        const tf = await get<ApiError>('/api/brokers/fake/bars?ticker=NIFTY&timeframe=2D');
        assert.equal(tf.body.default, 'D');
    });

    it('streams live bars over the WebSocket and releases them on close', async () => {
        broker.candlesEnabled = false; // keep the live seed out of it: bars come from the ticks below
        await app.listen({ host: '127.0.0.1', port: 0 });
        const { port } = app.server.address() as AddressInfo;
        const socket = new WebSocket(`ws://127.0.0.1:${port}/api/stream`);
        const messages: ServerMessage[] = [];
        socket.on('message', (data) => messages.push(JSON.parse(String(data)) as ServerMessage));
        await new Promise((resolve) => socket.once('open', resolve));

        socket.send(JSON.stringify({ type: 'subscribe', id: 'r5', broker: 'fake', ticker: 'RELIANCE', timeframe: '5' }));
        await waitFor(() => broker.feed.listeners.has('EQ|RELIANCE'));
        broker.feed.push('EQ|RELIANCE', { time: istTime('2025-12-17', 600) + 1_000, price: 1480 });
        await waitFor(() => messages.some((m) => m.type === 'bar'));
        assert.deepEqual(messages.find((m) => m.type === 'bar'), {
            type: 'bar', id: 'r5',
            bar: { time: istTime('2025-12-17', 600), open: 1480, high: 1480, low: 1480, close: 1480 },
        });

        socket.send('{"type":"subscribe"}');
        socket.send(JSON.stringify({ type: 'subscribe', id: 'x', broker: 'fake', ticker: 'NOPE', timeframe: '5' }));
        await waitFor(() => messages.filter((m) => m.type === 'error').length === 2);
        assert.deepEqual(messages.filter((m) => m.type === 'error').map((m) => m.type === 'error' && m.id), [undefined, 'x']);

        socket.close();
        await waitFor(() => !broker.feed.listeners.has('EQ|RELIANCE'));
    });
});
