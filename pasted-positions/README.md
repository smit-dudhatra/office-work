# Pasted Positions

Paste cells copied from Excel (or a broker's positions page), or drop a spreadsheet, and see them as a table you can sort, filter and export.

- **React + Vite** client in `client/`
- **Express** API in `server/`. It parses the data and returns JSON; nothing is stored.

## Run

```bash
npm install
npm run dev          # API on :5050, UI on http://localhost:5173
```

The API restarts when a file in `server/` changes, and the terminal says which one (`Change detected in …`). It
doesn't watch `node_modules`, so restart `npm run dev` after an `npm install`. While it restarts, the UI's dev proxy
logs `http proxy error … ECONNRESET` / `ECONNREFUSED` for the requests it cut off; that is expected. The live
streams reconnect by themselves, and the margin and lot sizes are asked for again every 3 seconds until the API is back.
The Angel One login survives the restart (see [Data sources](#data-sources)).

The watcher is `scripts/dev-server.js`, not `node --watch`: a file counts as changed only when its modified time or
size does (or it is added or removed). On Windows with last-access time updates on
(`fsutil behavior query disablelastaccess`), merely reading a file updates its access time, which `node --watch`
counts as a change: it restarted the API at every start (Node importing `server/` reads it) and whenever an editor or
a search opened a file there.

The PowerShell scripts are in `powershell/`. A change to one is picked up when its PowerShell process next starts
(the Excel reader's after 2 idle minutes or a restart of the API).

Production-style (one port):

```bash
npm run build
npm start            # http://localhost:5050
```

## Using it

- **Paste**: press `Ctrl+V` anywhere on the page, or click *Paste from clipboard*.
- **File**: drag a `.xlsx / .xls / .xlsm / .xlsb / .ods / .csv / .tsv / .txt` file (max 10 MB) onto the page, or click *Browse file*. Each sheet of a workbook gets its own tab.
- **Path**: paste a file's full path into *Excel file path* (or pick the file with *Browse…*) and press *Open*, then
  choose the sheet to scan. The table follows that sheet as it changes (see [Excel file by path](#excel-file-by-path)).
- Click a column header to sort (ascending → descending → off). The filter box matches rows containing all of the words you type.
- **Export CSV** downloads the rows currently shown (filtered and sorted).
- **Export JPEG** downloads a picture of the table as pasted: the pasted columns in their order, every row in pasted
  order (the filter and sort are ignored), the cell colours (header too), and the live LTP and P&L filled in. The
  Side, Delta and Live P&L columns and the # column are left out. A bold **Total** row at the bottom adds up only
  the **No. Lot** (`No. Lot`, `No. of Lots`, `Lots`) and **P&L** (`P&L`, `PnL`) columns, over every row, using the
  values as shown (live P&L where there is one). Below it come the lots summary (SELL / BUY × CE / PE, with
  totals) and the points summary (LTP × lots, CE / PE × SELL / BUY, Total = SELL − BUY), the same figures as on
  screen, and beside them a NIFTY 50 table: the time of the snapshot, the time
  left to 3:40 PM ("Market closed" after it and at weekends), the LTP with its change from the previous close
  (points and %), today's high and low with the time each was made, and today's range (high − low). Times are IST.
  The high and low, and when each was made, are of the session only, 9:15:00 AM to 3:40:00 PM (see
  [Today's high and low](#todays-high-and-low)), so a pre-open price never shows up as the high or low, or 9:07 as
  its time.
  **First CE At** / **First PE At** show the lowest SELL CE strike and the highest SELL PE strike (flips included),
  the first each way NIFTY reaches, in the nearest expiry that has a sold option:
  `25200 PE (-268.80, -1.06%) OTM @ 40.65 LTP`. The
  distance is strike − LTP, in points and as a % of the NIFTY LTP: negative below the LTP, positive above it, as
  the breakeven's are. *OTM* / *ITM* says whether the option is out of or in the money (a CE is out of it above the
  LTP, a PE below). The option's LTP is left off until the live feed has it. The header shows the same (see
  [First CE / PE](#first-ce--pe)).

## Excel file by path

*Excel file path* opens a spreadsheet on the computer running the server by its full path, e.g.
`D:\trades\positions.xlsx` (Explorer's *Copy as path* quotes are fine), and lists its sheets, hidden ones marked.
**Browse…** picks the file in the Windows *Open* dialog instead and puts its path in the box, ready to *Open*. The
dialog opens on the computer running the server (on top of other windows; click it to type), in the folder of the
path already in the box. A browser's own file picker can't be used for this: it never tells the page where the file
is, so the drop area's *Browse file* stays a one-time load of a copy.
Choose the sheet to scan; it is read as a dropped file's sheet is (same header detection, numbers, colours and
notes), and everything else on the page works on it the same way.

- **Open in Excel**: while the workbook is open in Excel, the sheet is read from Excel itself: what's on screen,
  edits not yet saved and live formula values included, with the colours conditional formatting gives (a BUY row
  coloured yellow by a rule counts as yellow). Any Excel window counts; nothing is ever opened or started.
- **Not open**: the saved file is read instead (up to 50 MB), as a dropped file is.
- The status line under it says which: *Live from Excel* or *Saved file*, and when it was last checked.
- **Auto-refresh** (on by default, remembered in this browser) checks the sheet every 2 seconds, or twice as long as
  a read takes when that's slower, and updates the table only when something changed, keeping its sort, filter and
  open panels. Sides flipped by hand stay until a position changes (a row added, removed or edited). **Reload** checks
  now. Closing the workbook in Excel switches to the saved file; opening it switches back.
- While a cell is being edited in Excel (or a dialog is open), Excel doesn't answer: the table keeps its last data
  and the status says so until Excel is free. A first read then shows the saved file.
- Any other failure to read from Excel shows the saved file with a note, and the terminal logs it once (until it
  changes) with the step that failed, e.g. `Reading from Excel failed: reading the cells: …`.
- The path and sheet are remembered in this browser: next time *Open* goes straight to the same sheet. A workbook
  with a single visible sheet opens it straight away.
- Only from the computer running the server (other computers get a 403), since it reads that computer's files.

How it reads Excel: `powershell/excel.ps1` runs in Windows PowerShell and finds the workbook in Windows' Running Object
Table by its path (a OneDrive / SharePoint workbook, whose address is a web one, by its file name when only one
matches). It exports the used range in one call (Excel's XML Spreadsheet format), which SheetJS reads, and asks Excel
for the colour shown by each cell with conditional formatting. Excel takes ~20 ms per colour query, so cells are
grouped where they match, the colours are reused while the sheet is unchanged, and the queries stop after 3 seconds
(a note then says some colours are missing). An unchanged sheet takes ~0.3 s to check (500 rows × 21 columns).
The PowerShell process starts with the first read (a few seconds) and exits after 2 minutes without one. Reading
from Excel needs Windows; elsewhere, or if PowerShell can't start, the saved file is read and a note says why.

## What the parser does

- The header is the first well-filled row; title lines above it are skipped.
- Numbers like `1,234.50`, `12,34,567`, `₹500`, `(2,017.50)` (negative) and `-27.45%` are read as numbers. `-`, `--` and `N/A` count as blank.
- Values that start with a leading zero (`007`) stay as text.
- An existing `Total` / `Grand Total` row is dropped, because the table works out its own totals.

## Totals and colours

These are header-name rules in `client/src/lib/columns.js`:

- **Green / red by sign**: headers containing P&L, PnL, M2M, MTM, profit, loss, gain, realised / unrealised, chg or change.
- **Totals row**: every numeric column except % columns and per-unit ones (LTP, price, avg, strike, open / high / low / close, greeks, chg).
  The totals follow the filter.

## Cell background colours

Data cells keep their background colour (header cells keep the app's style on screen, and their own colour in the
JPEG export). White counts as no fill.

- **Pasted from Excel / Google Sheets**: the colours as shown, including conditional formatting. They come from the
  clipboard's HTML copy, which is matched cell by cell against the pasted text; if they don't line up, a note says
  the colours were left out.
- **Pasted from a web page**: the cell's (or its row's) background, if the page sets one. Translucent colours are
  blended onto white.
- **Files**: fills set on cells in `.xlsx` / `.xlsm` / `.xls`. Conditional formatting is not evaluated in files.
  For those colours, copy the cells from Excel and paste them instead.

Text on a coloured cell is dark or light, whichever reads better on that colour, in both themes. P&L cells keep
their green / red when it is readable on the fill. CSV export has no colours.

## Live position delta (NIFTY options)

When the pasted table has an **Expiry** column (e.g. `27-Oct`), a **Strike** column, a CE / PE column and a
quantity (**Total Lot Size**, **Qty**, or **Lot Size** × **No. Lot**), each row is read as a NIFTY option position:

- **Side**: a row is a **BUY** when most of its cells are filled yellow, otherwise a **SELL**. Click the BUY / SELL
  tag to flip a row (a dashed outline marks rows changed by hand).
- **Delta** comes with every Upstox tick of the option (see [Data sources](#data-sources)). On the Angel One
  fallback it comes from Angel's option-greeks API instead, every 3 seconds during market hours (09:15–15:40 IST)
  and every minute outside them. Put deltas are negative.
- **Delta (qty)** = option delta × quantity, positive for BUY and negative for SELL. **Delta (lots)** divides by the
  lot size (from the sheet, else Angel's instrument list). The summary above the table shows the net for every row;
  the Total row follows the filter.
- An expiry without a year means the nearest such date (`27-Oct` → 27-Oct-2026).

### Live LTP and P&L

When the table also has **Buy Price** and **Sell Price** columns (headers with `buy` / `sell` and `price`, `avg` or
`rate`; `Buy @` and `Sell @` are not matched), each row's option price comes tick by tick from the live feed
(see [Data sources](#data-sources)), so the LTP and P&L move on every trade.

- A **BUY**'s entry is its Buy Price, so the LTP is shown in its **Sell Price** cell. A **SELL**'s entry is its Sell
  Price, so the LTP is shown in its **Buy Price** cell. The pasted value in that cell is replaced on screen (the
  tooltip shows it) and the cell is italic with an accent edge. Flipping a row's side moves the LTP to the other column.
- **P&L** = (sell price − buy price) × quantity, with the LTP as the missing leg. It appears in a **Live P&L** column
  (next to the deltas), in the Total row, and as **Live P&L** at the top of the table. A pasted `P&L` column is
  recomputed in place; `Rs.`, `Multiple` and `%` stay as pasted.
- A row with no price from Angel One, or no entry price in the sheet, keeps its pasted cells and is left out of the
  total (a note says how many).
- Each strike is priced once over the quote API when it first appears, so outside market hours the LTP is the last
  close. CSV export has the live values.
- Symbol tokens come from Angel's `OpenAPIScripMaster.json`. It is read from the folder above this one (shared with
  `angel_nifty_oi.py`) and downloaded again when it wasn't written today.

### Expiry P&L

**Expiry P&L @ <NIFTY LTP>** in the header is the P&L if NIFTY 50 expired at its LTP now. It moves with every NIFTY
tick (the same live price as the daily analysis card).

- Each option of the nearest expiry in the sheet is worth what it would settle at: in the money, CE = NIFTY − strike
  and PE = strike − NIFTY; out of the money (or less than a rupee in), ₹1.00. That value is the missing leg, as the
  LTP is for Live P&L: P&L = (sell − buy) × quantity, with each row's side (flips included).
- Options of later expiries would still be trading, so they count at their live LTP (their Live P&L). The label then
  names the expiry that settles, e.g. *Expiry P&L (09 Nov)*.
- Like Live P&L, it needs the Buy Price and Sell Price columns; a row with no entry price is left out, and a note says
  how many.

### P&L simulator

**P&L simulator**, a row under the lots table, lists the P&L if NIFTY 50 closes the nearest expiry at each price from
1% below the lowest strike in the sheet to 1% above the highest (every position counts, BUY or SELL, any expiry), every
50 points. Each end is rounded to the nearest 50: with strikes from 24600 to 25950, 24600 − 1% = 24354 and
25950 + 1% = 26209.5, so the closes are 24350, 24400 … 26150, 26200.

- Beside each close's P&L, **From LTP** gives how far that close is from the NIFTY LTP, signed: `-0.52%` below it,
  `+0.06%` above it ((close − LTP) ÷ LTP). It moves with the LTP, and shows *—* while the LTP isn't known yet.

- It starts closed (click it to open), and opens closed again for each new paste. Closed, it still shows the range,
  the breakeven, and the max profit and max loss with the NIFTY price each is made at.
- Each close is worked out as the Expiry P&L is: the nearest expiry's options at what they are in the money (₹1.00 out
  of it), later expiries at their live LTP, every row with the side it shows (flips included). At the NIFTY LTP the
  two give the same figure.
- The closes with the highest P&L are green and those with the lowest red, every close that ties included, so a flat
  max-profit zone (between the sold strikes of an iron condor, say) shows whole. They are named for what they are:
  when even the lowest P&L is a profit, it's *Least profit* rather than *Max loss* (and *Least loss* when even the
  highest is a loss).
- Beside each amount, in the simulator's row and beside the table, is the NIFTY price it's made at: one close for a
  single peak (*Max profit 6,675.00 @ NIFTY 24,800*, a butterfly), the whole zone when it's flat
  (*Max profit 3,750.00 @ NIFTY 24,800 – 25,700*). A zone that reaches the end of the table, with the P&L flat past
  it, is open-ended: *Max loss -15,000.00 @ NIFTY ≥ 26,000*, since it's the same at every close above. Where the P&L
  keeps changing past the end (a sold option with no hedge), the price is the table's last close and the amount is
  only the most within the table.
- An amber badge, *LTP: 25,724.25*, marks the NIFTY LTP between the closes either side of it (here between 25,700 and
  25,750), and moves with it. While that spot is scrolled out of view, the badge stays pinned under the table's header
  or at its bottom, so the LTP is always in sight; opening the simulator scrolls the table to centre it.
- Like Expiry P&L, it needs the Buy Price and Sell Price columns; a row with no entry price is left out, and a note
  says how many. It isn't in the CSV or JPEG export.

#### Breakeven

**Breakeven** in the header, in the simulator's row and beside its table gives the NIFTY closes where the expiry P&L
turns between profit and loss, with each one's distance from the NIFTY LTP and the range between them as a % of the
LTP: `24,749 – 25,751`, `-1.02% / +2.98% · range 4.01%` (range = (upper − lower) ÷ LTP). The percentages move with
the LTP. In the table, a divider marks each breakeven between the closes either side of it.

- The levels are exact, not rounded to 50, and found wherever they are, outside the table's range too (a short
  straddle's often are; their dividers then go above the first row or below the last). The P&L is a straight line
  between the points where an option of the nearest expiry starts to be worth more than ₹1 (CE: strike + 1, PE:
  strike − 1), so each breakeven is worked out from the line it falls on, not estimated.
- It names the profit zone, so it reads right for any shape: `24,749 – 25,751` (loss outside, e.g. an iron condor),
  `Above 24,755` (a sold put), `Below 24,401 and above 25,599` (a bought straddle, loss in between). With no
  breakeven it says *None*, and whether that's no loss at any close or a loss at every close.
- With later expiries, they count at their live P&L as in the simulator, so the breakeven moves with their prices and
  the label names the expiry that settles, e.g. *Breakeven (25 Nov)*.

### First CE / PE

**First CE** and **First PE** in the header are the first sold options the market reaches each way, the same as the
JPEG's *First CE At* / *First PE At*: the lowest SELL CE strike (NIFTY rising) and the highest SELL PE strike (NIFTY
falling), flips included, in the nearest expiry that has a sold option. Under the strike: its distance from the LTP in
points and as a % of the LTP, whether it's out of or in the money, then the option's LTP, e.g. `25,200 PE` /
`-268.80 (-1.06%) OTM @ 40.65`.

- Once NIFTY crosses it, it stays on that strike and shows *ITM*, however deep: with 25,600 and 25,650 CE sold and
  NIFTY at 25,640.10, First CE is `25,600 CE` / `-40.10 (-0.16%) ITM`, not the nearer 25,650.

- The distance is strike − LTP for both: negative below the LTP and positive above it, the same way round as the
  breakeven's percentages. So a PE out of the money is negative and a CE out of the money positive.
- The colour is the moneyness, not the sign: green and *OTM* out of the money (CE above the LTP, PE below it), red
  and *ITM* in it, plain and *ATM* at the LTP. It moves with every NIFTY tick; the strike itself only changes when
  the sold positions do.
- They show when at least one row is a SELL. With no SELL CE (or PE) the figure is *—*, *no SELL CE*. With more than
  one expiry in the sheet, the label names the expiry, e.g. *First CE (25 Nov)*.

### Margin

The header shows the **Margin (NRML)** the positions need. The broker works it out for all of them together, so hedges
(e.g. a call bought above a sold one) lower it, as they would in the account. **Return on margin** = Live P&L ÷ margin.

- A broker counts a hedge only between options in the same request, so all of them always go in one request. Which
  broker depends on the number of legs (options left after netting, see below):
  - **up to 20**: Upstox (product `D`), or Angel One if Upstox fails;
  - **21–50**: Angel One only (`CARRYFORWARD`), since Upstox takes at most 20 instruments per request.
- More than 50 legs, or 21–50 while Angel One isn't logged in, can't be worked out: the margin shows **—** and a note
  says why (legs exceed the limit of 50, or Angel One login is not done).
- Each row counts with the side it shows, so flipping a row's BUY / SELL works the margin out again. Rows of the same
  option are netted first: a BUY and a SELL of it offset each other.
- It's worked out when the sheet is pasted, when a side is flipped, and when you press ↻ next to it. It doesn't
  follow the market by itself; press ↻ for a fresh figure. While a new one loads, the last one stays, dimmed.
- **Margin details**, a row under the header, opens the broker's calculation: SPAN + exposure + premium of the bought
  options = margin without the hedge benefit, − the hedge benefit = the final margin, with where and when it was worked
  out. A part the broker doesn't list separately shows as *Other* (Angel One gives no exposure figure, so for it the
  line is *Exposure & other*). Whether the row is open is remembered in this browser. Hovering the margin figure
  shows the same numbers.
- A row whose option isn't in Angel's instrument list (expired, or a strike that isn't listed) is left out of the
  margin, and a note says how many.

### Lots by side and CE / PE

A small table under the header counts the lots of every position by side (SELL / BUY rows) and option type
(CE / PE columns), with totals. It counts every position, whatever the filter.

- A row counts with the side it shows, so flipping its BUY / SELL moves its lots to the other row.
- Lots = quantity ÷ lot size. The lot size is the sheet's **Lot Size** column, else the one Angel's instrument list
  gives for the expiry (the same goes for **Delta (lots)**). A row with neither is left out, and a note says how many.

### Points by CE / PE and side

Beside the lots table, a **Points** table adds up the live LTP × lots of every position by option type (CE / PE
rows) and side (SELL / BUY columns): 2 lots at an LTP of 40.65 count as 81.30. **Total** = SELL − BUY for each row,
and the Total row adds up CE and PE. It counts every position, whatever the filter.

- A row counts with the side it shows, so flipping its BUY / SELL moves it to the other column.
- It uses the same live LTP as the price columns, so it moves on every tick, and like them it needs the **Buy Price**
  and **Sell Price** columns (see [Live LTP and P&L](#live-ltp-and-pl)). Without them the table isn't shown.
- Lots = quantity ÷ lot size, the same as in the lots table.
- It shows *…* until every row has its first price and the lot sizes have loaded. A row Angel One has no price for, or
  with no lot size, is left out, and a note says how many.
- The JPEG export has it too, between the lots table and the NIFTY 50 table.

## NIFTY 50 daily analysis

A card at the top of the page compares the NIFTY 50 LTP with levels on the daily timeframe. It updates on every
tick (see [Data sources](#data-sources)) and can be hidden (the choice is remembered in this browser).

| Row | Status | Bias | Value |
| --- | --- | --- | --- |
| Prev Day Low / Close / High | Above or Below (LTP ≥ level is Above) | Above Bullish, Below Bearish | the previous session's low / close / high |
| LTP vs Prev Green Low | Above or Below | Above Bullish, Below Bearish | low of the latest green day (close > open) before today |
| LTP vs Prev Red High | Above or Below | Above Bullish, Below Bearish | high of the latest red day (close < open) before today |
| Prev Week Low / Close / High | Above or Below | Above Bullish, Below Bearish | the previous calendar week's low, last close and high |
| Current Candle (today up or down) | Green when LTP ≥ today's open, else Red | Green Bullish, Red Bearish | — |
| Previous Candle | Green or Red | Green Bullish, Red Bearish | — |
| Near To High (Bullish) | (today's high − LTP) ÷ LTP | Bullish under 0.25%, else Neutral | today's high |
| Near To Low (Bearish) | (LTP − today's low) ÷ LTP | Bearish under 0.25%, else Neutral | today's low |
| Is Inside Candle? (Sideways) | Yes when today's high and low are within the previous day's | Yes Sideways, No Neutral | — |
| At All-Time High? | Yes when LTP ≥ the highest high before today | Yes Bullish, No Neutral | the highest high, today's included |
| Distance From All-Time High | (all-time high − LTP) ÷ LTP | Bullish under 2%, else Neutral | the all-time high |
| Distance From 52-Week Low | (LTP − 52-week low) ÷ LTP | Bearish under 2%, else Neutral | lowest low since the same date a year back, today's included |
| LTP vs 5 / 21 / 252 EMA | Above or Below | Above Bullish, Below Bearish | EMA of daily closes, with the LTP as today's close |
| 5 vs 21 EMA Distance | (5 EMA − 21 EMA) ÷ LTP | positive Bullish, negative Bearish | — |

The card's header counts the rows by bias and gives a verdict: Bullish or Bearish, whichever has more rows, or
Neutral when they're even (sideways and neutral rows don't count towards either side).

- Past candles come from Upstox's historical-candle API (Angel One's on the fallback), loaded once a day, back as
  far as the source has them (the all-time high's tooltip says from when; Upstox goes back to 1990). A candle for
  today in that data is ignored; today's candle is the live one.
- When the market is closed, the last session is shown, and the card says so.

### Today's high and low

Today's high and low (in this card, and the JPEG's *Nifty Made High At* / *Made Low At* and range) are taken over the
session only, **9:15:00 AM to 3:40:00 PM IST**, both included, so the pre-open (9:00–9:08) and anything after 3:40 PM
don't count. The feed's own day high and low can include the pre-open, so they aren't used as they are:

- They come from the day's 1-minute candles (Upstox, else Angel One), the whole minutes in the session only (the
  9:15 candle is the first, the 3:39 one the last), and from the LTP of every tick in the session while the app is
  open. The higher high and the lower low win; when a candle and a tick are level, the earlier time does. The time
  is the minute (or the tick) it was made.
- The candles load once a day, and again (at most once a minute) when the feed's high or low goes past the session's
  and has moved since they last loaded: a high or low the ticks missed, e.g. while the feed was down. A feed high or
  low that hasn't moved since is the pre-open's, and is left alone.
- Before 9:15 AM there is no high or low yet, so the rows that need them show *—*. Until the candles first load (a
  moment at start), the feed's high and low stand in, without a time.

## Data sources

**Upstox** is the main source. The server holds one Upstox V3 market-data WebSocket with the NIFTY 50 index (full
mode: LTP with the day's open, high and low) and the option strikes of the pasted table (`option_greeks` mode: LTP,
delta and IV on every tick), and loads daily candles from its historical-candle API (ten years per request). The
WebSocket address is fetched from Upstox's authorize endpoint on each connect (the feed URL redirects there, which
a WebSocket can't follow). It opens while a page needs it, reconnects with backoff (2s up to a minute) when it
drops, and closes when no page is open. Pages get at most four updates a second. Upstox needs
`UPSTOX_ACCESS_TOKEN` in `.env` (the same one `upstox-webscoket.py` uses): the 1-year read-only Analytics Token from
the Upstox Developer Apps page, or a daily access token (expires around 3:30 AM IST).

**Angel One** is the fallback. It takes over when Upstox has no token, refuses the connection, or its feed fails
three times in a row: the NIFTY 50 index (Quote mode) and the strikes (LTP mode) over its SmartStream WebSocket
(pinged every 10 seconds), daily candles and a quote over REST, and delta from the 3-second greeks poll. Upstox is
retried in the background meanwhile, and the app goes back to it as soon as its feed is up. Status lines say
*Live from Upstox* or *Live from Angel One (fallback)*.

While Angel isn't logged in, a slim banner keeps the TOTP form at the top of the page, so the fallback is ready
before Upstox ever fails. If Upstox fails while Angel isn't logged in, the banner becomes the full one and says why
Upstox is unavailable.

Option instrument keys on Upstox are `NSE_FO|<NSE token>`, the token Angel uses, so one instrument list (Angel's)
serves both.

Market hours here are 09:15–15:40 IST on weekdays (holidays aren't known).

Angel One credentials are read from this folder's `.env`, else from the one in the folder above (shared with the
Python scripts): `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_PIN` and, optionally, `ANGEL_TOTP_SECRET`.
With the secret, the server logs in by itself. Without it, a banner at the top of the page asks for the current
six-digit TOTP (one login serves the daily analysis, the positions and the live feed), and the login only works
from the computer running the server. The session lasts until Angel expires it (the token's own expiry, else
midnight IST), across restarts of the server: it is saved in `.angel-session.json` in this folder (git-ignored) and
picked up again on the next start, unless it has expired or `ANGEL_CLIENT_CODE` has changed. The file is deleted as
soon as Angel rejects the session. Keep it private: until it expires, the token works with Angel's whole API, orders
included (this app only reads market data); delete the file to log out.
`ANGEL_GREEKS_POLL_SECONDS` changes the 3-second interval.

## API

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| POST | `/api/parse/text` | JSON `{ text, html? }` | `{ source, sheets: [{ name, columns, rows, notes, fills?, headerFills? }] }` |
| POST | `/api/parse/file` | multipart, field `file` | same |
| POST | `/api/workbook/sheets` | JSON `{ path }` | `{ path, name, via: 'excel' \| 'file', sheets: [{ name, hidden }], notes }` |
| POST | `/api/workbook/browse` | JSON `{ start? }` (the path in the box) | `{ path }` once a file is chosen in the Windows *Open* dialog, or `{ cancelled: true }`; a 409 while the dialog is already showing |
| POST | `/api/workbook/read` | JSON `{ path, sheet, since? }` | `{ source, token, sheets: [table] }`, or `{ source, token, unchanged: true }` when the sheet is as it was at `since` (an earlier `token`). `source` = `{ kind: 'path', path, name, sheet, via: 'excel' \| 'file', readAt, modifiedAt? }`. While Excel is busy, a read with `since` is a 409 `{ error, busy: true }` |
| GET | `/api/greeks/stream?expiries=27OCT2026&quotes=27OCT2026:22050PE` | — | server-sent events: `status` `{ state, message, source, angelLogin }` (greeks), `feed` `{ state, message }` (WebSocket), `greeks` `{ expiry, fetchedAt, strikes: { '22050PE': { delta, iv } } }`, `ltps` `{ expiry, ltps: { '22050PE': price \| null } }` (changed strikes only) |
| GET | `/api/daily/stream` | — | server-sent events: `status` `{ state, message, source, angelLogin }`, `daily` `{ symbol, updatedAt, date, ltp, today: { open, high, low, highAt, lowAt }, prevDay, prevWeek, prevGreen, prevRed, allTimeHigh, low52Week, ema }` |
| POST | `/api/margin` | JSON `{ positions: [{ expiry: '27OCT2026', strike, type: 'CE' \| 'PE', quantity, buy }] }` | `{ source: 'upstox' \| 'angel' \| null, final, required, benefit, span, exposure, premium, legs, missing, skipped: [{ source, reason }], at }` (`final` is after the margin benefit; `source` is null when every position is offset). More than 50 legs is a 400, Angel One not logged in for 21–50 legs a 503 |
| GET | `/api/lot-sizes?expiries=27OCT2026,03NOV2026` | — | `{ '27OCT2026': 65 }`, null for an expiry Angel One doesn't list |
| POST | `/api/angel/login` | JSON `{ totp }` | `{ ok: true }` |

`today` is the session's, 9:15:00 AM to 3:40:00 PM IST (null before 9:15 AM); `highAt` / `lowAt` are when its high
and low were made (ms since 1970, null when not known yet).

`fills` is only present when some data cell has a colour. It has the same shape as `rows`, and each entry is
`'#RRGGBB'` or `null`. `headerFills` (one entry per column, same format) is only present when some header cell has
a colour.

Errors come back as `{ error }` with status 400. The `/api/workbook` endpoints answer only requests from this
computer.
