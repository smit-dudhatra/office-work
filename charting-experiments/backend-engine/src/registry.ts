import { type BrokerId, type BrokerStatus, istDateKey } from '@charting/shared';
import { BrokerConfigError, BrokerStartError, type BrokerAdapter } from './brokers/types.ts';
import { type CatalogOptions, InstrumentCatalog } from './instruments/catalog.ts';
import { describe } from './lib/http.ts';
import type { Logger } from './lib/logger.ts';

/** Instrument masters change every morning (new strikes, rolled expiries). */
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

interface Slot {
    adapter: BrokerAdapter;
    status: Omit<BrokerStatus, 'feed' | 'instruments' | 'listed'>;
    catalog: InstrumentCatalog | null;
    attempts: number;
    timer: NodeJS.Timeout | null;
}

export interface ReadyBroker {
    adapter: BrokerAdapter;
    catalog: InstrumentCatalog;
}

/**
 * Owns the configured broker adapters, in priority order. Each starts independently: one broker
 * failing (or lacking credentials) never blocks another. Failures are retried with backoff,
 * except rejected credentials (retrying could lock the account) and missing configuration.
 */
export class BrokerRegistry {
    private readonly slots: Slot[];
    private readonly catalogOptions: Omit<CatalogOptions, 'today'>;
    private readonly log: Logger;
    private stopped = false;

    constructor(adapters: BrokerAdapter[], catalogOptions: Omit<CatalogOptions, 'today'>, log: Logger) {
        this.slots = adapters.map((adapter) => ({
            adapter,
            status: { id: adapter.id, displayName: adapter.displayName, state: 'starting' },
            catalog: null,
            attempts: 0,
            timer: null,
        }));
        this.catalogOptions = catalogOptions;
        this.log = log;
    }

    start(): void {
        for (const slot of this.slots) {
            void this.boot(slot);
        }
    }

    /** In configured priority order. */
    statuses(): BrokerStatus[] {
        return this.slots.map((slot) => ({
            ...slot.status,
            instruments: slot.catalog?.size ?? 0,
            listed: slot.catalog?.listed.length ?? 0,
            feed: slot.adapter.feed.state,
        }));
    }

    has(id: BrokerId): boolean {
        return this.slots.some((slot) => slot.adapter.id === id);
    }

    /** The broker when it is ready to serve, else null. */
    ready(id: BrokerId): ReadyBroker | null {
        const slot = this.slots.find((s) => s.adapter.id === id);
        return slot && slot.status.state === 'ready' && slot.catalog ? { adapter: slot.adapter, catalog: slot.catalog } : null;
    }

    async stop(): Promise<void> {
        this.stopped = true;
        for (const slot of this.slots) {
            if (slot.timer) clearTimeout(slot.timer);
        }
        await Promise.allSettled(this.slots.map((slot) => slot.adapter.stop()));
    }

    private async boot(slot: Slot): Promise<void> {
        const log = this.log.child({ broker: slot.adapter.id });
        slot.status = { ...slot.status, state: 'starting' };
        delete slot.status.message;
        try {
            await slot.adapter.start();
            slot.catalog = await this.buildCatalog(slot.adapter);
            slot.status = { id: slot.adapter.id, displayName: slot.adapter.displayName, state: 'ready' };
            slot.attempts = 0;
            log.info({ instruments: slot.catalog.size, listed: slot.catalog.listed.length, collisions: slot.catalog.collisions }, 'broker ready');
            this.schedule(slot, REFRESH_INTERVAL_MS, () => this.refresh(slot, log));
        } catch (error) {
            const message = describe(error);
            if (error instanceof BrokerConfigError) {
                slot.status = { ...slot.status, state: 'disabled', message };
                log.warn(`broker disabled: ${message}`);
                return;
            }
            if (error instanceof BrokerStartError && !error.retryable) {
                slot.status = { ...slot.status, state: 'error', message };
                log.error(`broker failed: ${message}`);
                return;
            }
            const delay = Math.min(RETRY_BASE_MS * 2 ** slot.attempts, RETRY_MAX_MS);
            slot.attempts++;
            slot.status = { ...slot.status, state: 'error', message: `${message} (retrying in ${Math.round(delay / 1000)} s)` };
            log.error({ retryInMs: delay }, `broker failed: ${message}`);
            this.schedule(slot, delay, () => this.boot(slot));
        }
    }

    private async refresh(slot: Slot, log: Logger): Promise<void> {
        try {
            slot.catalog = await this.buildCatalog(slot.adapter);
            log.info({ instruments: slot.catalog.size }, 'instruments refreshed');
        } catch (error) {
            log.warn({ err: describe(error) }, 'instrument refresh failed; keeping the previous list');
        }
        this.schedule(slot, REFRESH_INTERVAL_MS, () => this.refresh(slot, log));
    }

    private async buildCatalog(adapter: BrokerAdapter): Promise<InstrumentCatalog> {
        const instruments = await adapter.loadInstruments();
        return new InstrumentCatalog(instruments, { ...this.catalogOptions, today: istDateKey(Date.now()) });
    }

    private schedule(slot: Slot, delayMs: number, run: () => Promise<void>): void {
        if (this.stopped) {
            return;
        }
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = setTimeout(() => {
            slot.timer = null;
            void run();
        }, delayMs);
        slot.timer.unref();
    }
}
