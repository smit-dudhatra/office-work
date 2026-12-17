import type { BrokerStatus } from '@charting/shared';
import { PineWorkerEngine } from '@luxalgo/vela-pinets';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { useEffect, useRef } from 'react';
import { BackendProvider } from '../data/backend-provider.ts';
import { StreamClient } from '../data/stream-client.ts';
import { PINE_INDICATORS } from '../indicators.ts';

/** `NSE:` is a listing prefix: it resolves through the first ready broker. */
const DEFAULT_SYMBOL = 'NSE:NIFTY';
/** localStorage key of the saved workspace (layout, symbols, drawings, indicators). */
const PERSIST_KEY = 'charting-experiments';

interface Props {
    /** Ready brokers in priority order; becomes Vela's provider registration order. */
    brokers: ReadonlyArray<Pick<BrokerStatus, 'id' | 'displayName'>>;
}

/**
 * Mounts a Vela workspace (the full chart app: topbar, symbol search, layouts, drawings,
 * indicators, replay) into a div. Vela owns that DOM; React only creates and destroys it.
 * It is rebuilt only when the SET of brokers changes, never on unrelated re-renders.
 */
export function ChartWorkspace({ brokers }: Props) {
    const host = useRef<HTMLDivElement>(null);
    const brokerKey = brokers.map((b) => `${b.id}:${b.displayName}`).join(',');

    useEffect(() => {
        const element = host.current;
        if (!element) return;
        const stream = new StreamClient();
        const providers = Object.fromEntries(brokers.map((broker) => [broker.id, () => new BackendProvider(broker, stream)]));
        const workspace = new VelaWorkspace(element, {
            layout: '1',
            symbol: DEFAULT_SYMBOL,
            timeframe: '5',
            live: true,
            theme: 'dark',
            timezone: 'Asia/Kolkata',
            providers,
            engines: { pine: () => new PineWorkerEngine() },
            indicators: PINE_INDICATORS,
            persist: PERSIST_KEY,
            autofocus: true,
        });
        if (import.meta.env.DEV) {
            // Console access while developing: `workspace.chart`, `workspace.cells()`, `workspace.getState()`.
            Object.assign(window, { workspace });
        }
        return () => {
            workspace.destroy();
            stream.close();
        };
        // `brokerKey` captures every field of `brokers` the effect reads.
    }, [brokerKey]);

    return <div ref={host} className="chart-host" />;
}
