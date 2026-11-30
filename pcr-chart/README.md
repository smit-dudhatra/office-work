# NIFTY PCR live chart (Lightweight Charts)

Interactive browser version of `../nifty_pcr_chart.py`, built on
[TradingView Lightweight Charts](https://www.npmjs.com/package/lightweight-charts) v5.
It reads the dated JSON written by `angel_nifty_oi.py` and never modifies it.

## Run

```bash
cd pcr-chart
npm install      # first time only
npm run dev      # opens http://localhost:5191
```

Keep `angel_nifty_oi.py` running in another terminal; the chart updates as soon as the file changes.

## What's on the page

- **Day**: "Live · today" follows today's IST file and rolls over at midnight; or pick any saved day found under `oi_data/`.
- **PCR range**: only points with `min < PCR < max` are drawn (default `0.25 < PCR < 2.25`); others become gaps. Saved in the browser.
- **15m / 30m / 1h / Day**: visible window, ending at the newest snapshot. **Live** keeps that window sliding as new data arrives; dragging or zooming the chart turns it off.
- **ATM dots**: mark the strike that was ATM at each minute. The current ATM line is thicker and shows its value on the price axis.
- **Legend**: each strike's newest PCR (flagged *above/below range* when outside the filter). Click to hide or show, double-click to isolate, hover to highlight. Keyboard: Enter/Space to toggle, Shift+Enter to isolate.
- **Tooltip**: every visible strike's PCR at the hovered minute, highest first, plus that minute's ATM.
- **Theme**: light/dark toggle (top right). By default it follows your OS setting.

Line colours are fixed per strike (`strike / 50 mod 8`), so a strike keeps its colour across days and filter changes.
Strikes 400 points apart share a hue; one of each such pair is drawn dashed.

## Configuration (optional)

Set these in the shell or in a `pcr-chart/.env` file:

| Variable | Default | Meaning |
|---|---|---|
| `PCR_JSON_FILE` | `../oi_data/nifty_pcr.json` | Base path given to `angel_nifty_oi.py --json-file` |
| `PCR_REFRESH_SECONDS` | `0.5` | How often the server checks the file for changes |
| `PCR_PORT` | `5191` | Dev server port |

## Layout

- `server/pcr-api.ts`: Vite plugin. `GET /api/days` lists the saved days, and `GET /api/stream?date=today|YYYY-MM-DD` streams the parsed JSON over Server-Sent Events. Parsing mirrors `parse_snapshots()` in the Python viewer.
- `src/main.ts`: the chart, legend, tooltip and controls.
- `src/pcr-types.ts`: the data format shared by the server and the page.
