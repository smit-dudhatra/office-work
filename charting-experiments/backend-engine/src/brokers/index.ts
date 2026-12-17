import type { Config } from '../config.ts';
import type { Logger } from '../lib/logger.ts';
import { AngelAdapter } from './angel/angel.ts';
import { DemoAdapter } from './demo/demo.ts';
import type { BrokerAdapter } from './types.ts';
import { UpstoxAdapter } from './upstox/upstox.ts';

/**
 * THE plug point for brokers: one factory per id accepted in `BROKERS`.
 * To add a broker, implement BrokerAdapter in `brokers/<id>/` and register it here.
 */
const FACTORIES: Record<string, (config: Config, log: Logger) => BrokerAdapter> = {
    upstox: (config, log) => new UpstoxAdapter({ accessToken: config.upstox.accessToken, cacheDir: config.cacheDir }, log),
    angel: (config, log) => new AngelAdapter({ ...config.angel, cacheDir: config.cacheDir }, log),
    demo: () => new DemoAdapter(),
};

export function createAdapters(config: Config, log: Logger): BrokerAdapter[] {
    const adapters: BrokerAdapter[] = [];
    for (const id of new Set(config.brokers)) {
        const factory = FACTORIES[id];
        if (factory) {
            adapters.push(factory(config, log.child({ broker: id })));
        } else {
            log.warn(`unknown broker "${id}" in BROKERS (known: ${Object.keys(FACTORIES).join(', ')})`);
        }
    }
    return adapters;
}
