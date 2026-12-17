import type { FastifyBaseLogger } from 'fastify';

/** The pino logger Fastify creates; adapters get a `log.child({ broker })`. Never log credentials. */
export type Logger = FastifyBaseLogger;
