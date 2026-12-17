# AGENTS.md: charting-experiments

Instructions for AI coding agents and developers working in this folder. Read this file before
you change anything here. It covers how the project is built, the rules the code must keep, and
how to check your work.

## What this is

[Vela](https://www.npmjs.com/package/@luxalgo/vela) charts by LuxAlgo on Indian market data.
`backend-engine` is a TypeScript proxy in front of the brokers (Upstox, Angel One). It serves
candle history over REST and live candles over a WebSocket, and keeps every broker credential on
the server. `frontend` is a React page that hosts Vela's ready-made chart app (`VelaWorkspace`),
with Pine Script® support. The backend only reads market data and never trades.

## Layout

```
charting-experiments/
├── AGENTS.md                 this file (CLAUDE.md imports it)
├── package.json              npm workspaces: shared, backend-engine, frontend
├── tsconfig.base.json        strict settings shared by shared/ and backend-engine/
├── shared/src/               @charting/shared: the wire contract and pure helpers
│   ├── protocol.ts           REST + WebSocket types; change these FIRST
│   ├── timeframes.ts         Vela timeframe parsing, session-anchored buckets
│   ├── market.ts             exchanges, IST, session hours
│   └── bars.ts               Bar, normalize, aggregate
├── backend-engine/src/       @charting/backend-engine (Fastify 5, Node 24, no build step)
│   ├── index.ts / app.ts     entry point, server setup and error mapping
│   ├── config.ts             env vars (see .env.example)
│   ├── registry.ts           starts brokers, retries, refreshes instrument lists every 6 h
│   ├── history.ts            HistoryService: pages broker windows, aggregates timeframes
│   ├── live.ts               LiveHub: builds candles from ticks, one series per broker+ticker+timeframe
│   ├── instruments/          Instrument model, broker-neutral tickers, InstrumentCatalog
│   ├── brokers/              index.ts (factory = the plug point), types.ts, socket-feed.ts
│   │   ├── upstox/           V3 REST + protobuf feed (MarketDataFeedV3.proto, MIT, from upstox-js-sdk)
│   │   ├── angel/            SmartAPI REST + SmartStream v2 binary feed, TOTP login
│   │   └── demo/             synthetic broker for development and verification
│   ├── routes/               api.ts (REST), stream.ts (WebSocket)
│   └── testing/              FakeBroker / FakeFeed for tests
├── frontend/src/             @charting/frontend (Vite 8, React 19)
│   ├── data/                 BackendProvider (Vela DataProvider), StreamClient, api
│   ├── components/           ChartWorkspace (mounts VelaWorkspace)
│   └── indicators.ts         Pine scripts offered in the Indicators picker
├── Vela/ lightweight-charts/ openalgo-charts/   reference clones; see "Reference folders"
```

## Commands

Run from `charting-experiments/` with Node 24 or later.

| Command | What it does |
|---|---|
| `npm install` | Install all workspaces |
| `npm run dev` | Backend on :8792 (`node --watch`) plus Vite on :5192, which proxies `/api` and the WebSocket |
| `npm run dev:demo` | Same, with the synthetic `demo` broker only: no credentials needed (backend flag `--brokers=demo`, which beats `BROKERS`). Stop `npm run dev` first: only one dev stack can run, because Vite refuses a second copy and the ports are fixed |
| `npm run check` | Typecheck everything, then run all tests. **Must pass before you finish.** |
| `npm run typecheck` / `npm test` | The two halves of `check` |
| `npm run build` | Build the frontend into `frontend/dist` |
| `npm start` | Backend only. It also serves `frontend/dist` on :8792 when that folder exists |

Single test file: `node --test backend-engine/src/history.test.ts`.

## How it fits together

```
Upstox / Angel One  (REST candles, instrument masters, tick WebSockets)
        │   BrokerAdapter: login, instrument master, raw candles, raw ticks (keep it thin)
        ▼
backend-engine
  BrokerRegistry ── InstrumentCatalog per broker (broker-neutral tickers, listed subset)
  HistoryService ── native interval → pages windows → aggregate ──▶ GET /api/brokers/:b/bars
  LiveHub        ── ticks → session-anchored candles, 250 ms flush ─▶ WS  /api/stream
        │   @charting/shared: the wire types and the same bucket math on both sides
        ▼
frontend
  BackendProvider (one Vela DataProvider per ready broker, registered in priority order)
  StreamClient (one WebSocket, multiplexed, resubscribes after reconnect)
  VelaWorkspace (+ PineWorkerEngine) owns the chart DOM; React only mounts and destroys it
```

REST: `GET /api/health`, `GET /api/brokers/:broker/symbols` (listed universe),
`GET /api/brokers/:broker/symbols/:ticker` (any known ticker),
`GET /api/brokers/:broker/bars?ticker&timeframe&from&to&limit`.
Errors are always an `ApiError` (`{ code, error, finest?, default? }`).

## Domain rules the code relies on

Breaking any of these shows up as wrong candles, not as errors. Rules 1–7 have tests; keep them
passing. Rule 8 is frontend-only: check it in the browser (`request.security` returns values).

1. **Bar time is the bar's OPEN time in epoch ms.** Bars are ascending and de-duplicated, and the
   newest bar is the forming one. Emitting a later `time` closes the previous bar; there is no
   close event.
2. **Daily and coarser bars are dates stamped 00:00 UTC of the IST trading date.** Both brokers
   stamp them 00:00 IST, so adapters convert with `istDateStamp()`. Weeks start on Monday and
   months on the 1st.
3. **Intraday buckets are anchored to the session open:** 09:15 IST on NSE/BSE/NFO/BFO, 09:00 on
   MCX. A 60m bar opens at 09:15, 10:15, and so on. History aggregation and the live hub use the
   same `bucketStart()`. Ticks outside the session are ignored.
4. **Timeframes use Vela's spellings.** A bare number is minutes. `D`, `W`, `M` are day, week and
   MONTH; lowercase `m` is minutes. Seconds and multi-day (`2D`) are not served: the API answers
   422 `unsupported_timeframe`, and the provider rethrows it as Vela's `DataUnavailableError`.
5. **Tickers are broker-neutral**, built from instrument fields so both brokers agree:

   | Kind | Ticker | Listing prefix |
   |---|---|---|
   | Index | `NIFTY`, `BANKNIFTY`, `INDIAVIX`, `SENSEX` | `NSE` / `BSE` |
   | Equity (NSE EQ series only) | `RELIANCE`, `M&M`, `BAJAJ-AUTO` | `NSE` |
   | Future | `NIFTY30DEC25FUT` (underlying + ddMMMyy + FUT) | `NFO` / `BFO` / `MCX` |
   | Option | `NIFTY30DEC2526000CE`, `GAIL27JAN26167.5PE` | `NFO` / `BFO` / `MCX` |

   Routing in Vela: `NSE:NIFTY` uses the listing prefix and goes to the first registered broker
   (backend priority). `UPSTOX:NIFTY`, `ANGEL:NIFTY` and `DEMO:NIFTY` name a provider explicitly.
   A ticker must be unique within one broker, because Vela passes `getBars` the ticker without its
   prefix. That is why BSE equities and BSE stock derivatives are left out: they would collide
   with NSE's.
6. **Units:** both instrument masters give tick size in paise, and Angel gives strikes in paise
   too. Angel feed prices are int64 paise. Upstox expiries are epoch ms at 15:29:59 IST.
7. **The symbol list is curated.** Vela has no server-side search: it indexes every row from
   `listSymbols()` in the browser. List indices, NSE equities, all futures, and options for
   `OPTION_UNDERLYINGS` at their nearest `OPTION_EXPIRIES` only, about 7–8k rows per broker. Every
   other contract stays loadable by explicit ticker.
8. **`getSymbolInfo` goes to Pine as `syminfo.*`, and Vela fills nothing in.** `tickerid` must be
   set, or `request.security(syminfo.tickerid, …)` returns na. It is `PROVIDER:TICKER`, so
   secondary series stay on the chart's broker.

## Code conventions

- **TypeScript strict everywhere** (`noUncheckedIndexedAccess` too). The compiler is TypeScript 7
  and is used for typechecking only.
- **The backend and shared run as TypeScript directly** (Node 24 type stripping). Use erasable
  syntax only: no `enum`, no `namespace`, no constructor parameter properties, no decorators.
  `erasableSyntaxOnly` enforces this. Relative imports carry the `.ts` extension. Use
  `import type` for type-only imports (`verbatimModuleSyntax`).
- ESM only. Indent with 4 spaces, use single quotes and semicolons. Named exports.
- Change the wire contract in `shared/src/protocol.ts` first, then both ends. Validate untrusted
  input at the edge: Fastify schemas for REST, `parseClientMessage` for WebSocket frames.
- Keep broker adapters thin. Chunking, aggregation, bucketing and live candle building belong to
  `HistoryService`, `LiveHub` and `shared`, so every broker behaves the same.
- Prefer Node built-ins (`fetch`, `node:crypto`, `node:zlib`, `process.loadEnvFile`, `node:test`)
  over new dependencies. Add a dependency only when it removes real code or risk.
- Errors: `UpstreamError` (broker failure, maps to 502), `BrokerConfigError` (missing credentials,
  broker disabled), `BrokerStartError` (`retryable` decides retry), `ApiHttpError` (any other 4xx).
- Logging goes through Fastify's pino logger (`app.log`, `log.child({ broker })`). **Never log
  tokens, PINs, TOTPs, request headers or request bodies.**
- Each module opens with a doc comment saying what it owns. Comments explain why, not what.

## Working with Vela

- Pinned to `~0.11.4`. Vela is pre-1.0 and its API "is still stabilizing". Its own docs ship in
  the package; read them before you guess:
  - `node_modules/@luxalgo/vela/docs/user/`: `data-providers.md`, `workspace.md`, `options.md`,
    `api-reference.md`, `scripting-engines.md`
  - `node_modules/@luxalgo/vela/docs/contributing/adding-a-data-provider.md`
  - `node_modules/@luxalgo/vela/skills/*/SKILL.md`, including `upgrading-vela` for version bumps
  - Exact types: `node_modules/@luxalgo/vela/dist/*.d.ts`
- `DataProvider` must stay stateless: take ticker and timeframe from each call's arguments. A
  thrown error is read as "empty", so retry transient failures inside the provider (`withRetry`).
- `VelaWorkspace` owns its DOM. React creates it in an effect and calls `destroy()` on cleanup.
  StrictMode's double mount is expected and safe. In dev, `window.workspace` gives you
  `workspace.chart` (for example `chart.data.resolve('NSE:NIFTY')` or `chart.on('bar', …)`).
- **Attribution:** every chart shows a "Vela™" watermark (Apache-2.0 NOTICE, §4(d)). Do not
  disable it (`renderer.set('attribution', false)`) unless equivalent visible attribution, linking
  to the project, appears elsewhere on the page.
- **Pine is AGPL-3.0.** `@luxalgo/vela-pinets` and `pinets` are AGPL-3.0, so the frontend bundle
  is AGPL-covered. Serving it to anyone else over a network brings AGPL source-offer obligations.
  Keep Pine code out of `backend-engine`. Vela's 70+ native indicators need no engine.
  `PineWorkerEngine` runs scripts in a Web Worker it starts from an inlined Blob; no Vite worker
  config is needed.

## Brokers

| | Upstox | Angel One |
|---|---|---|
| Credentials | `UPSTOX_ACCESS_TOKEN` (daily, or the 1-year Analytics Token) | `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_PIN`, `ANGEL_TOTP_SECRET` |
| History | `/v3/historical-candle/…` (past days) + `/intraday/…` (today) | `getCandleData` |
| Native intervals | minutes 1–300, day, week, month | 1/3/5/10/15/30/60 minutes, day |
| Window limits | ≤15m: 1 month; >15m: 1 quarter; day: 1 decade | 30/60/100/100/200/200/400 days; day: 2000 days |
| Rate limits | 50/s, 500/min, 2000 per 30 min (we space calls 150 ms apart) | 3/s for candles (we space calls 350 ms apart) |
| Feed | V3 WebSocket, protobuf; subscribe frames must be BINARY; `full` mode gives day volume | SmartStream v2; JSON text subscribe; binary little-endian ticks; text `ping` every 10 s |
| Connection limits | 2 feed connections per user (the Python `upstox-webscoket.py` uses one) | 3 sessions per client code, 1000 tokens per session |
| Instrument master | `assets.upstox.com/…/{NSE,BSE,MCX}.json.gz` | `OpenAPIScripMaster.json` (about 40 MB) |

Both masters are cached in `backend-engine/.cache/` and downloaded at most once per IST day.

- **Never retry an Angel login that was rejected.** Repeated wrong PIN or TOTP attempts can lock
  the account. `BrokerStartError(retryable: false)` stops retries; only network errors and 5xx
  responses retry.
- **demo** (`npm run dev:demo`, or `demo` in `BROKERS`) gives deterministic synthetic prices for `NIFTY`, `BANKNIFTY` and
  `RELIANCE`, plus two MCX futures. History and ticks come from the same price function. MCX
  trades until 23:55 IST, so the live path can be tested in the evening.

### Adding a broker

1. Create `backend-engine/src/brokers/<id>/` with a class implementing `BrokerAdapter`
   (`brokers/types.ts`). Extend `SocketFeed` for its tick WebSocket.
2. Map the broker's instrument master to `Instrument` with the shared ticker builders
   (`futureTicker`, `optionTicker`, `indexTicker`, `cleanSymbol`, `paiseToRupees`). Add a test
   that one contract gets the SAME ticker as on Upstox and Angel (see `brokers/brokers.test.ts`).
3. Register a factory in `brokers/index.ts` and document its env vars in `.env.example` and here.
4. The frontend needs no change: it registers whatever `/api/health` reports as ready.

## Configuration

All settings come from env vars (`backend-engine/.env.example` documents each one). Lookup order,
first value wins: the shell, then `backend-engine/.env`, then the repo-root `.env` used by the
Python scripts (same variable names). Empty values count as unset, so a blank placeholder never
hides a later file's value. On this machine the files are split: broker credentials are in the
repo-root `.env`, shared with the Python scripts; settings are in `backend-engine/.env`. Both are
git-ignored. `node --watch` does not watch `.env` files, so restart after editing one. Main
variables: `BROKERS` (priority order),
`UPSTOX_ACCESS_TOKEN`, `ANGEL_*`, `OPTION_UNDERLYINGS`, `OPTION_EXPIRIES`, `HOST`, `PORT`,
`CACHE_DIR`, `LOG_LEVEL`, `LOG_PRETTY`. The frontend reads `BACKEND_URL` (default
`http://127.0.0.1:8792`) for its dev proxy.

## Testing and verification

- `npm run check` must pass. Tests use `node:test` and sit next to the code as `*.test.ts`.
- Tests never touch the network. Use `testing/FakeBroker` (history, live, API) and rows copied
  from the real instrument masters (mapping tests). Pin times to a fixed past date
  (`istTime('2025-12-17', …)`), never `Date.now()`.
- Pure logic (timeframes, aggregation, decoders, ticker building) needs a unit test. A change to
  bar timing needs a test showing where the bucket edges fall.
- **End to end:** `npm run dev:demo`, then:
  - `curl localhost:8792/api/health`
  - `curl "localhost:8792/api/brokers/demo/bars?ticker=NIFTY&timeframe=15&limit=5"`
  - open http://127.0.0.1:5192
  Live candles only move inside sessions: NSE 09:15–15:30 IST on weekdays, MCX until 23:55.
- Use real brokers only with the user's own credentials, and only for read-only calls.

## Safety rules

- **Market data only.** Never add order placement, modification, or funds or holdings endpoints,
  even "for later".
- Never commit `.env`, tokens or downloaded masters; `.gitignore` covers `.env`, `.cache/` and
  `dist/`. Never print secret values while debugging; list variable NAMES only.
- The server has no authentication and binds to `127.0.0.1`. Do not change `HOST` to expose it.
- Respect broker rate limits (the adapters' `RateLimiter`), and never loop on a failing broker
  call.

## Reference folders

`Vela/`, `lightweight-charts/` and `openalgo-charts/` are nested git repositories recorded as
gitlinks with no `.gitmodules`, so they are EMPTY on a fresh clone. They are read-only
references: not part of the build, not npm workspaces, never edited from here. Use the published
`@luxalgo/vela` package and its docs in `node_modules` instead. `../open-source chart/` is an
older frontend-only Vela 0.9 prototype with a synthetic `DemoProvider`.

## Known gaps

- There is no `getCalendar` (exchange holidays), so Vela's market-status badge cannot show
  "closed" or "holiday". `../nifty-holiday-finder.py` shows where NSE publishes the holidays.
- The backend is a proxy only: no candle store. Vela caches bars in memory per page.
- For weeks and months, Upstox's historical API ends yesterday; today reaches the bar through
  live ticks.
- The listed-symbols JSON is about 0.8 MB per broker; HTTP compression would shrink it.
- The frontend bundle is about 3.9 MB (1.1 MB gzipped), mostly Vela plus PineTS.

## Definition of done

- [ ] `npm run check` passes.
- [ ] Behaviour checked against the running app (demo broker at least), not only tests.
- [ ] Wire-contract changes made in `shared/` first, and both ends updated.
- [ ] No secrets in code, logs or commits. No trading endpoints.
- [ ] This file is updated when a rule, command or broker changes.
