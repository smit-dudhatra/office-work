import {
    API_PREFIX,
    type ApiError,
    type Bar,
    type HealthResponse,
    MAX_BARS_PER_REQUEST,
    type SymbolDetails,
    type SymbolRow,
    parseTimeframe,
} from '@charting/shared';
import type { FastifyInstance } from 'fastify';
import type { HistoryService } from '../history.ts';
import { type Instrument, toSymbolDetails } from '../instruments/instrument.ts';
import type { BrokerRegistry, ReadyBroker } from '../registry.ts';

/** A handled failure with a status and an ApiError body (see the error handler in app.ts). */
export class ApiHttpError extends Error {
    readonly status: number;
    readonly body: ApiError;

    constructor(status: number, body: ApiError) {
        super(body.error);
        this.status = status;
        this.body = body;
    }
}

export interface ApiDeps {
    registry: BrokerRegistry;
    history: HistoryService;
    startedAt: number;
}

interface BrokerParams {
    broker: string;
}

interface BarsQuerystring {
    ticker: string;
    timeframe: string;
    from?: number;
    to?: number;
    limit?: number;
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiDeps): void {
    const { registry, history } = deps;

    app.get(`${API_PREFIX}/health`, async (): Promise<HealthResponse> => {
        const brokers = registry.statuses();
        return {
            ok: true,
            startedAt: deps.startedAt,
            brokers: [...brokers.filter((b) => b.state === 'ready'), ...brokers.filter((b) => b.state !== 'ready')],
        };
    });

    app.get<{ Params: BrokerParams }>(`${API_PREFIX}/brokers/:broker/symbols`, async (req): Promise<readonly SymbolRow[]> => {
        return readyBroker(registry, req.params.broker).catalog.listed;
    });

    app.get<{ Params: BrokerParams & { ticker: string } }>(
        `${API_PREFIX}/brokers/:broker/symbols/:ticker`,
        async (req): Promise<SymbolDetails> => toSymbolDetails(instrument(readyBroker(registry, req.params.broker), req.params.ticker)),
    );

    app.get<{ Params: BrokerParams; Querystring: BarsQuerystring }>(`${API_PREFIX}/brokers/:broker/bars`, {
        schema: {
            querystring: {
                type: 'object',
                required: ['ticker', 'timeframe'],
                properties: {
                    ticker: { type: 'string', minLength: 1, maxLength: 64 },
                    timeframe: { type: 'string', minLength: 1, maxLength: 16 },
                    from: { type: 'integer', minimum: 0 },
                    to: { type: 'integer', minimum: 0 },
                    limit: { type: 'integer', minimum: 1, maximum: MAX_BARS_PER_REQUEST },
                },
            },
        },
    }, async (req): Promise<Bar[]> => {
        const broker = readyBroker(registry, req.params.broker);
        const inst = instrument(broker, req.query.ticker);
        const raw = req.query.timeframe;
        const tf = parseTimeframe(raw);
        if (!tf) {
            throw new ApiHttpError(422, {
                code: 'unsupported_timeframe',
                error: `Timeframe "${raw}" is not served: use minutes below a day, D, W or M (and multiples of W and M).`,
                finest: '1',
                default: /s$/i.test(raw) ? '1' : 'D',
            });
        }
        const { from, to, limit } = req.query;
        return history.getBars(broker.adapter, inst, tf, {
            ...(from === undefined ? {} : { from }),
            ...(to === undefined ? {} : { to }),
            ...(limit === undefined ? {} : { limit }),
        });
    });
}

export function readyBroker(registry: BrokerRegistry, id: string): ReadyBroker {
    const ready = registry.ready(id);
    if (ready) {
        return ready;
    }
    if (!registry.has(id)) {
        throw new ApiHttpError(404, { code: 'unknown_broker', error: `Unknown broker "${id}"` });
    }
    const status = registry.statuses().find((s) => s.id === id);
    throw new ApiHttpError(503, {
        code: 'broker_unavailable',
        error: `Broker "${id}" is ${status?.state ?? 'unavailable'}${status?.message ? `: ${status.message}` : ''}`,
    });
}

export function instrument(broker: ReadyBroker, ticker: string): Instrument {
    const inst = broker.catalog.get(ticker);
    if (!inst) {
        throw new ApiHttpError(404, { code: 'unknown_symbol', error: `${broker.adapter.displayName} has no instrument "${ticker}"` });
    }
    return inst;
}
