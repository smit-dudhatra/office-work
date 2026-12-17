import type { BrokerStatus, HealthResponse } from '@charting/shared';
import { useEffect, useMemo, useState } from 'react';
import { ChartWorkspace } from './components/ChartWorkspace.tsx';
import { api } from './data/api.ts';

const HEALTH_POLL_MS = 10_000;

export function App() {
    const [health, setHealth] = useState<HealthResponse | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let controller = new AbortController();
        const poll = () => {
            controller.abort();
            controller = new AbortController();
            api.health(controller.signal).then(
                (next) => {
                    setHealth(next);
                    setError(null);
                },
                (reason: unknown) => {
                    if (!controller.signal.aborted) setError(`backend-engine is not reachable (${String(reason)})`);
                },
            );
        };
        poll();
        const timer = setInterval(poll, HEALTH_POLL_MS);
        return () => {
            clearInterval(timer);
            controller.abort();
        };
    }, []);

    // Only the SET of ready brokers matters to the chart; a new object every poll must not rebuild it.
    const readyKey = health?.brokers.filter((b) => b.state === 'ready').map((b) => `${b.id}:${b.displayName}`).join(',') ?? '';
    const ready = useMemo(
        () => health?.brokers.filter((b) => b.state === 'ready').map(({ id, displayName }) => ({ id, displayName })) ?? [],
        [readyKey],
    );

    return (
        <div className="app">
            <header className="topline">
                <span className="title">Charting experiments</span>
                {health?.brokers.map((broker) => <BrokerBadge key={broker.id} broker={broker} />)}
            </header>
            <main className="chart-area">
                {ready.length > 0 ? (
                    <ChartWorkspace brokers={ready} />
                ) : (
                    <Notice error={error} health={health} />
                )}
            </main>
        </div>
    );
}

function BrokerBadge({ broker }: { broker: BrokerStatus }) {
    const detail = broker.state === 'ready'
        ? `${broker.listed.toLocaleString()} listed of ${broker.instruments.toLocaleString()} instruments · feed ${broker.feed}`
        : broker.message ?? broker.state;
    return (
        <span className={`badge badge-${broker.state}`} title={detail}>
            <span className="dot" />
            {broker.displayName}
            {broker.state === 'ready' && broker.feed !== 'idle' ? <span className="feed">{broker.feed}</span> : null}
        </span>
    );
}

function Notice({ error, health }: { error: string | null; health: HealthResponse | null }) {
    if (error) {
        return (
            <div className="notice">
                <h1>Waiting for the backend</h1>
                <p>{error}</p>
                <p>Start it with <code>npm run dev</code> in <code>charting-experiments/</code>.</p>
            </div>
        );
    }
    if (!health) {
        return <div className="notice"><p>Connecting to backend-engine…</p></div>;
    }
    const starting = health.brokers.some((b) => b.state === 'starting');
    return (
        <div className="notice">
            <h1>{starting ? 'Brokers are starting…' : 'No broker is ready'}</h1>
            <ul>
                {health.brokers.map((b) => (
                    <li key={b.id}><strong>{b.displayName}</strong>: {b.message ?? b.state}</li>
                ))}
            </ul>
            {!starting ? (
                <p>
                    Put credentials in <code>backend-engine/.env</code> (see <code>.env.example</code>), or try the
                    synthetic feed with <code>npm run dev:demo</code>.
                </p>
            ) : null}
        </div>
    );
}
