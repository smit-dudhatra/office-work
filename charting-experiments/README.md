# charting-experiments

[Vela](https://www.npmjs.com/package/@luxalgo/vela) charts (LuxAlgo) on Indian market data from
Upstox and Angel One. The backend is TypeScript (Fastify) and proxies the brokers; the frontend is
React with the full Vela workspace: symbol search, layouts, drawings, 70+ native indicators, Pine
Script®, and bar replay.

## Run

```bash
cd charting-experiments
npm install
npm run dev                                          # open http://127.0.0.1:5192
```

Configuration lives in two git-ignored files:

- **Broker credentials:** the repo-root `.env` (`e:\office-work\.env`), shared with the Python
  scripts: `UPSTOX_ACCESS_TOKEN`, `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_PIN`, `ANGEL_TOTP_SECRET`.
- **Settings:** `backend-engine/.env`, with `BROKERS`, the port and the option list
  (`backend-engine/.env.example` documents every variable).

Restart `npm run dev` after editing either file. Without any credentials, try the synthetic feed with
`npm run dev:demo`. Stop any running `npm run dev` first: only one dev stack can run at a time.

| Command | |
|---|---|
| `npm run check` | Typecheck and run all tests |
| `npm run build && npm start` | Serve the built app from the backend on http://127.0.0.1:8792 |

## Symbols

- `NSE:NIFTY`, `NSE:RELIANCE`, `NFO:NIFTY30DEC25FUT`, `NFO:NIFTY30DEC2526000CE`, `MCX:CRUDEOIL19DEC25FUT`
  load from the first ready broker in `BROKERS`.
- `UPSTOX:NIFTY` and `ANGEL:NIFTY` pick a broker explicitly.

## Licensing

The Vela core is Apache-2.0, and its "Vela™" watermark must stay visible. Pine Script support
(`@luxalgo/vela-pinets`, `pinets`) is **AGPL-3.0**, which covers the frontend bundle.

See [AGENTS.md](AGENTS.md) for the architecture, rules and conventions.
