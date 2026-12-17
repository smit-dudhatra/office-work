import { existsSync } from 'node:fs';
import path from 'node:path';
import { API_PREFIX, type ApiError } from '@charting/shared';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { createAdapters } from './brokers/index.ts';
import type { BrokerAdapter } from './brokers/types.ts';
import type { Config } from './config.ts';
import { HistoryService, UnsupportedTimeframeError } from './history.ts';
import { UpstreamError } from './lib/http.ts';
import { LiveHub } from './live.ts';
import { BrokerRegistry } from './registry.ts';
import { ApiHttpError, registerApiRoutes } from './routes/api.ts';
import { registerStreamRoute } from './routes/stream.ts';

export interface BuildOptions {
    /** Replace the configured brokers (tests inject fakes). */
    adapters?: BrokerAdapter[];
    /** Fastify logger option; tests pass false. */
    logger?: boolean;
}

/** Build the server: REST + WebSocket routes, brokers starting in the background. Call `listen()` on the result. */
export async function buildApp(config: Config, options: BuildOptions = {}): Promise<FastifyInstance> {
    const app = Fastify({
        logger: options.logger === false ? false : {
            level: config.logLevel,
            ...(config.prettyLogs ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } } } : {}),
        },
        // Charts make many small requests; errors are still logged by the handler below.
        disableRequestLogging: true,
    });

    await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

    const adapters = options.adapters ?? createAdapters(config, app.log);
    const registry = new BrokerRegistry(adapters, {
        optionUnderlyings: config.optionUnderlyings,
        optionExpiries: config.optionExpiries,
    }, app.log);
    const history = new HistoryService();
    const live = new LiveHub(history, app.log.child({ part: 'live' }));

    app.setErrorHandler((error, req, reply) => {
        const send = (status: number, body: ApiError) => reply.status(status).send(body);
        if (error instanceof ApiHttpError) {
            return send(error.status, error.body);
        }
        if (error instanceof UnsupportedTimeframeError) {
            return send(422, { code: 'unsupported_timeframe', error: error.message, finest: '1', default: 'D' });
        }
        if (error instanceof UpstreamError) {
            req.log.warn({ url: req.url, code: error.code, status: error.status }, error.message);
            return send(502, { code: 'upstream', error: error.message });
        }
        if ((error as { validation?: unknown }).validation) {
            return send(400, { code: 'bad_request', error: (error as Error).message });
        }
        req.log.error({ err: error, url: req.url }, 'unhandled error');
        return send(500, { code: 'internal', error: 'Internal server error' });
    });

    registerApiRoutes(app, { registry, history, startedAt: Date.now() });
    registerStreamRoute(app, { registry, live });

    if (existsSync(path.join(config.frontendDist, 'index.html'))) {
        await app.register(fastifyStatic, { root: config.frontendDist });
        app.setNotFoundHandler((req, reply) => req.url.startsWith(API_PREFIX)
            ? reply.status(404).send({ code: 'not_found', error: `No route ${req.method} ${req.url}` } satisfies ApiError)
            : reply.sendFile('index.html'));
    }

    app.addHook('onClose', async () => {
        live.close();
        await registry.stop();
    });

    registry.start();
    return app;
}
