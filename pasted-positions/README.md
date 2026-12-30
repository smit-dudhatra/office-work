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
  totals), the live P&L summary (CE / PE × BUY / SELL, Total = BUY + SELL, + profit in green and - loss in red),
  the expiry P&L summary (the same table if NIFTY closes at its LTP, in points or rupees as its switch is set),
  the standard deviation (1 SD / 2 SD) and the probabilities on the expiry (see
  [Standard deviation](#standard-deviation-expected-move)), the same figures as on screen, and beside them a NIFTY 50
  table: the time of the snapshot, the time
  left to 3:40 PM ("Market closed" after it and at weekends), the LTP with its change from the previous close
  (points and %), today's high and low with the time each was made, and today's range (high − low). Times are IST.
  The high and low, and when each was made, are of the session only, 9:15:00 AM to 3:40:00 PM (see
  [Today's high and low](#todays-high-and-low)), so a pre-open price never shows up as the high or low, or 9:07 as
  its time. Below them, on a line of its own, comes the decayed-sells table at the slider's % (see
  [Decayed sells](#decayed-sells)).
  **First CE At** / **First PE At** show the lowest SELL CE strike and the highest SELL PE strike (flips included),
  the first each way NIFTY reaches, in the nearest expiry that has a sold option:
  `25200 PE (-268.80, -1.06%) OTM @ 40.65 LTP`. The
  distance is strike − LTP, in points and as a % of the NIFTY LTP: negative below the LTP, positive above it, as
  the breakeven's are. *OTM* / *ITM* says whether the option is out of or in the money (a CE is out of it above the
  LTP, a PE below). The option's LTP is left off until the live feed has it. The header shows the same (see
  [First CE / PE](#first-ce--pe)).
  While the header's *CE / PE distance* box is ticked, **CE Distance** / **PE Distance** follow them:
  `450 (BUY 25600 CE → SELL 26050 CE)`, or `— (no BUY CE)` (see [CE / PE distance](#ce--pe-distance)).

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

### Booked P&L (Total sheet)

When the workbook has a sheet named **Total** (any case), its rows are trades already closed. A box of its own under
the header shows **Booked P&L (08 Dec)**: the **P&L** cells of its rows whose **Expiry** is the nearest expiry in the
positions sheet (the one the Expiry P&L settles), added up. Beside it, **Net P&L (Booked + Live)** = Booked P&L + Live
P&L.

**Manual booked P&L**, beside Net P&L, is a checkbox and an amount to type (`-12,500`, `12,500.50`, `(2,017.50)` and
`₹1,000` all work). While it's ticked, the typed amount is the booked P&L and the Total sheet's sum isn't used: Net
P&L and everything *Add booked P&L to …* adds it to use the typed amount instead.

- The figure then has a **manual** tag, and the line under it still gives the Total sheet's sum for reference
  (*Total sheet: 3,480.50*, or why there is none). With the box empty or not a number, the booked P&L is *—*: the
  sheet's sum is never used in its place.
- The amount and the tick are remembered in this browser for that expiry only: once the positions' nearest expiry
  moves on (say to 15 Dec), it starts empty and unticked, and past expiries are forgotten.
- The box shows whenever there are positions, pasted cells and a workbook without a Total sheet included (its
  figure then says *no Total sheet* until Manual is ticked).

**Add booked P&L to …**, a checkbox in the box, adds the booked P&L to the **Expiry P&L**, **Max profit below / above
LTP** and the **P&L simulator** (every close, its max profit / loss and breakevens). The P&L curve moves up or down by
that amount, so the **Breakeven** in the header and the **Profit** probability in the Std Deviation table move with it.
With −7,500 booked, a short 25000 straddle sold at 100 × 75 has its breakevens at 24,901 – 25,099 instead of
24,801 – 25,199.

- Each figure that includes it has a **+ booked** tag (the simulator's says how much), and the probability row reads
  *Profit + booked*, in the JPEG too.
- It starts off, and the choice is remembered in this browser. It needs the Buy Price and Sell Price columns, and is
  greyed out until there's a booked P&L to add (no Total sheet or no Expiry / P&L column in it, and Manual unticked or
  empty).
- Live P&L and Return on margin never include it.

- The Total sheet needs an **Expiry** column (a header with *expir* in it), read as the positions' expiries are
  (`08-Dec`, `08 Dec 2026`, `08/12/2026`…), and a **P&L** column (`P&L` or `PnL`, else the first header with it in
  it, e.g. *Net P&L*; not a % one). Without either, the figure shows *—* and says which column is missing.
- Under the figure: how many rows were added up, e.g. *12 rows in Total*. Hovering it gives the columns used, and
  how many rows of the expiry had no P&L value (left out). Rows of other expiries are left out, and so is a
  `Total` / `Grand Total` row in the sheet (see [What the parser does](#what-the-parser-does)).
- **Opened by path**: the Total sheet is read alongside the sheet being scanned, from Excel while the workbook is
  open there (unsaved edits included), else from the saved file. It's checked every 2 seconds with *Auto-refresh*
  and on **Reload**, whatever sheet is scanned. Its colours aren't read, so it stays quick. Without a Total sheet
  the figure says *no Total sheet*, and the workbook is looked at again every 10 seconds in case one is added. A
  failed read keeps the last figure, with a note saying why.
- **Dropped workbook**: its Total sheet is used as it was dropped. Pasted cells have no Total sheet: type the amount
  with Manual.
- Net P&L shows once both figures are known, and needs the Buy Price and Sell Price columns, as Live P&L does.
  Neither is in the CSV or JPEG export, except the booked P&L under the
  [expiry P&L table](#expiry-pl-by-ce--pe-and-side)'s Total in the JPEG while it's added there.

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

#### Max profit below / above the LTP

**Max profit below LTP** and **Max profit above LTP**, in the header (after Breakeven), in the simulator's row and
beside its table, split the simulator's closes at the NIFTY LTP and give the highest expiry P&L on each side, the
NIFTY close(s) it's made at, and their distance from the LTP in points and as a %: with an LTP of 25,000, *Max profit
below LTP 10,425.00 @ 24,800 · -200.00 (-0.80%)* and *Max profit above LTP 10,425.00 @ 25,400 · +400.00 (+1.60%)*.
They move with the LTP.

- They're the simulator's figures (every 50 points, settled as the Expiry P&L is), so they always agree with its table.
- A flat zone shows whole, cut at the LTP: an iron condor sold at 24800 / 25700 with the LTP at 25,210 gives
  *24,800 – 25,200 · -410.00 (-1.63%) / -10.00 (-0.04%)* below and *25,250 – 25,700 · +40.00 (+0.16%) / +490.00
  (+1.94%)* above. A zone that runs on past
  the end of the table, with the P&L flat there, is open-ended: *≥ 25,000*.
- When even the highest P&L on a side is a loss, it's *Least loss* (the loss is smallest there).
- A close at the LTP exactly is on neither side. A side with no close (the LTP outside the table's range) shows *—*,
  and both show *…* until the LTP is known.
- In the simulator's table, those closes get a green bar on the left, unless they're the highest overall (already
  green).
- Where the P&L keeps rising past the end of the table (an unhedged bought option), the figure is only the most
  within the table, as for the simulator's max profit.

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

### CE / PE distance

The fifth tile of the header's second row shows how far apart the first BUY and the first SELL strike are each way. "First"
is as for [First CE / PE](#first-ce--pe): the lowest CE strike and the highest PE strike (flips included), in the
nearest expiry that has a sold option.

- **CE distance** = first SELL CE − first BUY CE, and **PE distance** = first BUY PE − first SELL PE. With NIFTY at
  25,600, a CE bought at 25,600 and one sold at 26,050 are 450 apart; so are a PE bought at 25,600 and one sold at
  25,150. Under the figure: `buy 25,600 → sell 26,050`.
- It's negative when the BUY is further out than the SELL (a CE bought above the sold one, or a PE below it).
- Only strikes count, so it doesn't move with NIFTY; it changes when the positions or their sides do.
- With no SELL of that type the figure is *—*, *no SELL CE*; with a SELL but no BUY of that type in that expiry,
  *—*, *no BUY CE · sell 26,050*. With more than one expiry in the sheet, the label names the expiry.
- The box in its label shows or hides both figures, here and in the JPEG export (after *First CE At* / *First PE
  At*). It is ticked at first and remembered in this browser.

### Max CE / PE OI

**Max CE OI** and **Max PE OI** in the header, after First CE / PE, are rank 1 of the [Top 3 OI](#top-3-oi) card: the
CE (and PE) strike with the most open interest, with its OI in lakhs, e.g. `26,000 · 225.96 L`. They move with
the card, and show *…* until it has OI.

- They're the card's strikes: ATM ± 10 of the positions' expiry when every position has the same one, else of the
  nearest NIFTY expiry (see [Top 3 OI](#top-3-oi)). When that isn't the positions' nearest expiry, the label names
  it, e.g. *Max CE OI (08 Dec)*.
- Hovering one gives the strikes it's ranked across and the exact OI.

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

### Live P&L by CE / PE and side

Beside the lots table, a **P&L** table adds up the live P&L of every position by option type (CE / PE rows) and side
(BUY / SELL columns): the same P&L as the **Live P&L** column, (LTP − buy price) × quantity for a BUY and (sell
price − LTP) × quantity for a SELL. **Total** = BUY + SELL for each row, and the Total row adds up CE and PE, so its
last cell is the live P&L of all the rows. It counts every position, whatever the filter.

- A profit is green with a **+**, a loss red with a **-** (0.00 has neither).
- An **ⓘ** sits after each of the four CE / PE × BUY / SELL amounts. It does nothing yet: its tooltip is to come.
- A row counts with the side it shows, so flipping its BUY / SELL moves it to the other column.
- It moves on every tick, and like the Live P&L column it needs the **Buy Price** and **Sell Price** columns (see
  [Live LTP and P&L](#live-ltp-and-pl)). Without them the table isn't shown.
- It shows *…* until every row has its first price. A row with no price from Angel One, or no entry price in the
  sheet, is left out, and a note says how many.
- The JPEG export has it too, between the lots table and the expiry P&L one, signed and coloured as on screen.

### Expiry P&L by CE / PE and side

Beside the P&L table, an **Expiry P&L** table of the same shape gives what every position makes if NIFTY 50 closes at
its LTP on the expiry day. The line under its name says which close, e.g. *08 Dec close @ 25,595.15*; it moves with
every NIFTY tick.

- Each row is settled as the header's [Expiry P&L](#expiry-pl) is: the nearest expiry's options at what they are in the
  money (₹1.00 out of it), later expiries at their live LTP, with the side each row shows (flips included).
- The **Points | Qty** switch in its corner changes this table only, and the choice is remembered in this browser.
  **Qty** is rupees: P&L per unit × quantity. **Points** is P&L per unit × lots (quantity ÷ lot size, as in the lots
  table). A CE sold at 51 that ends out of the money makes 50 a unit: with 2 lots of 65, +6,500.00 or +100.00 points.
- In Qty, its last cell is always the header's Expiry P&L. With *Add booked P&L to …* ticked (and an amount to add),
  two rows come under the Total: **+ Booked**, the [booked P&L](#booked-pl-total-sheet) (one amount, with no CE / PE or
  side), and **Net** = Total + booked, which is the header's figure. In Points they're left out, as the booked P&L is in
  rupees with no lots to turn it into points.
- It needs the **Buy Price** and **Sell Price** columns, and shows *…* until NIFTY has its LTP (and, for later expiries,
  their first prices and, in points, the lot sizes). A row with no entry price, no live price for a later expiry or,
  in points, no lot size is left out, and a note says how many.
- The JPEG export has it after the P&L table, in the unit the switch shows, with + Booked and Net when they show.

### Standard deviation (expected move)

Beside the expiry P&L table, a **Std Deviation** table gives the move the option market expects in NIFTY 50 by the
nearest expiry in the sheet (the one the expiry P&L settles), and a second table the probabilities on that expiry for
the positions.

- **1 SD** = NIFTY LTP × ATM IV × √(calendar days to expiry ÷ 365), in points and as a % of the LTP; **2 SD** is twice
  that. **Lower** / **Upper** = LTP ∓ the SD. NIFTY at the expiry is taken as normally distributed around the LTP
  with that SD, so the **Probability** that it closes between Lower and Upper is 68.27% for 1 SD and 95.45% for
  2 SD. With NIFTY at 25,595.15, an ATM IV of 15.12% and 5.22 days left: 1 SD = 462.97 (1.81%), 25,132.18 – 26,058.12.
- **ATM IV** is the IV of the strike nearest the NIFTY LTP, the average of its CE's and PE's (Upstox's CE and PE IVs
  of one strike can be a point or two apart; the average sits between them). The line under the table's name shows
  it and the time left, e.g. *ATM IV 15.12% · 5d 5h to 08 Dec*; hovering it gives the strike, both IVs and the
  formula.
- The time runs to **3:40 PM IST** on the expiry day, the session's end as the rest of the app has it, nights and
  weekends included (calendar days, as the IV is annual). From 3:40 PM the table says *08 Dec expiry closed*.
- The probabilities table, *On expiry · 08 Dec*, uses the same curve:
  - **First CE**: the probability NIFTY closes above the lowest SELL CE strike of that expiry (flips included), so
    it ends in the money; **First PE**: below the highest SELL PE strike. *no SELL CE* / *no SELL PE* when there is
    none in that expiry.
  - **Profit**: the probability NIFTY closes in the profit zone the breakevens mark out (see [Breakeven](#breakeven)),
    e.g. `24,749 – 25,751` for an iron condor, or `Below 25,773` for a bear call spread. It needs the Buy Price and Sell Price columns.
  - **SD away** is how many SDs the level is from the LTP: negative below it, positive above it (each breakeven's
    for Profit). A sold strike 1 SD out has about a 16% probability of ending in the money.
- It moves with every NIFTY tick and IV update, and the time left is counted down every 30 seconds. It shows *…*
  until NIFTY has its LTP and the ATM strike has an IV.
- The [daily candle chart](#nifty-50-daily-candle) draws the same Lower / Upper as its ±1 SD and ±2 SD lines.
- The ATM strikes are subscribed for it even when they aren't in the sheet: the strike nearest the LTP and the one
  either side, CE and PE, of the nearest expiry. They move with NIFTY once it is more than 50 points from the middle
  one, so NIFTY hovering between two strikes doesn't resubscribe on every tick. On the Angel One fallback the IVs come
  from its greeks poll, which has every strike.
- The JPEG export has both tables after the expiry P&L one, worked out at the time of the snapshot.

### Decayed sells

Below the lots and P&L tables, a **Decayed sells** card lists every SELL position (flips included)
whose live LTP has fallen more than the slider's % below its sell price. It counts every position, whatever the
filter, and shows only when the sheet has the Buy Price and Sell Price columns and at least one SELL.

- **Decay %** = (Sell Price − LTP) ÷ Sell Price. At 60%, a PE sold at 100 shows once its LTP is below 40: at 40.00
  it has decayed exactly 60%, not more. The decay is compared as shown, to 2 decimals.
- The **slider** goes from 0% to 100% in steps of 1% (the arrow keys move it too), starts at 60%, and is remembered
  in this browser. Its header says how many of the SELL rows it shows: *4 of 11 sells*.
- Each pasted row is a line of its own (two rows of the same strike are two lines), most decayed first, with the
  row number (**#**) it has in the pasted table, its **Expiry**, **Strike** and **Type**, then:
  **Lots** (quantity ÷ lot size), **Sell Price**, **LTP**, **Decay %**, **P&L** made so far ((Sell Price − LTP) ×
  quantity), **Premium Left** (LTP × quantity: what is still to make, or the cost to buy it back now) and **Points
  Left** (LTP × lots).
- The **Total** row adds up the lots, P&L, premium left and points left. Its Decay % is the P&L ÷ the premium the
  rows were sold for (Sell Price × quantity), so a big position counts for more than a small one.
- It moves with every option tick. The totals show *…* while a SELL row is still waiting for its first price (or
  the lot sizes are loading), and notes say how many rows are left out: no live price from Angel One, or no Sell
  Price to measure from. A row with no lot size is listed with *—* for its lots and points, and left out of those
  totals.
- The JPEG export has it on a line of its own below the summaries, at the slider's %: *SELL decayed > 60%*, one row
  per option (`02 Dec 25,200 PE`), *None* when no row qualifies.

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
| Near To High (Bullish) | (today's high − LTP) ÷ LTP | Bullish under the near threshold (0.25% unless changed), else Neutral | today's high |
| Near To Low (Bearish) | (LTP − today's low) ÷ LTP | Bearish under the near threshold, else Neutral | today's low |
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

### Near threshold

A slider of its own, above the daily analysis, sets how close the LTP must be to today's high or low to count as
near: **0.01% to 1%, in steps of 0.01%**, 0.25% until changed (remembered in this browser). It applies to both
cards: the table's Near To High / Near To Low rows (their labels show it, e.g. *(<0.25%)*, and their bias counts
towards the verdict) and the daily candle chart's Today High / Today Low badges. A level counts as near when it is
less than the threshold from the LTP.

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

## NIFTY 50 daily candle

A card under the daily analysis draws today's NIFTY 50 candle (open, high, low and the LTP as the close, live on
every tick) with the levels across it as horizontal lines, each labelled with its name, value and distance from the
LTP. It can be hidden (the choice is remembered in this browser).

| Line | Style |
| --- | --- |
| Today Open / High / Low | blue, solid |
| Week High / Low: this calendar week so far, today included | blue, dashed |
| Prev Day Close | orange, solid |
| Prev Day High / Low | orange, solid; switched on or off with the card's PD button |
| Prev Week High / Low / Close | orange, dashed |
| Last Green Low: the low of the last day that closed above its open; Last Red High: the high of the last day that closed below its open (today not counted; the table's Prev Green Low / Prev Red High) | green / red, round dots; switched on or off together with the card's G/R button |
| 5 / 21 / 252 EMA: of the daily closes, with the LTP as today's close (as in the table) | grey, dash-dot; each switched on or off with the card's EMA buttons |
| +1 / −1 SD and +2 / −2 SD: the LTP ± 1 SD and ± 2 SD to the expiry, from its ATM IV (see [Standard deviation](#standard-deviation-expected-move)) | purple, long dashes; 1 SD and 2 SD each switched on or off with the card's SD buttons |
| 52W High / Low: since the same date a year back, today included | aqua, dotted; drawn only when the LTP is within 1% of it |
| R1 / R2 / R3 (resistance): the 3 CE strikes with the most OI, R1 the most | red band; switched on or off with the card's OI button |
| S1 / S2 / S3 (support): the 3 PE strikes with the most OI, S1 the most | green band; switched on or off with the card's OI button |

- The price scale fits every line drawn, today's candle and the LTP. The 252 EMA can be several % away and shrink
  everything else, so it (or any EMA) can be switched off: all three are on until changed, and the choice is
  remembered in this browser. The SD buttons work the same way, 1 SD and 2 SD each (2 SD is often 3–4% away). The PD
  button works the same way for the previous day's high and low, and the G/R button for the last green low and last
  red high (each on until switched off, remembered in this browser). Levels at the same price share one line and one
  label (*Today High · Week High*; when the previous day was green, *Prev Day Low · Last Green Low*). Labels too close together are spread apart, each joined to its line by a leader.
- The SD lines are the Std Deviation table's Lower and Upper (see
  [Standard deviation](#standard-deviation-expected-move)): NIFTY LTP ∓ 1 SD / 2 SD, 1 SD = LTP × ATM IV ×
  √(calendar days to expiry ÷ 365). They sit around the LTP, so they move with it and each line's % is the SD as a %
  of the LTP. The expiry is the positions' nearest one while it trades (the table's), else the Top 3 OI card's, so
  the lines show with no sheet open too. The pointer readout gives the points, ATM IV, time left and the probability
  NIFTY closes the expiry within them. Until the ATM strike has an IV, or once that expiry has closed, a note under the
  chart says so.
- The OI strikes are the Top 3 OI card's, live (see [Top 3 OI](#top-3-oi)): the positions' expiry when every
  position has the same one, else the nearest expiry, ranked across the ATM strike ± 10. Each label carries the strike's OI in lakhs (*R1 (225.96 L)*); the pointer readout adds the rank
  and expiry. The OI button is on until switched off, remembered in this browser; while the OI hasn't come yet, a
  note under the chart says so.
- The candle has its outline and wicks in the text colour (white in dark mode, near-black in light) and its body
  filled by direction: green when the close (the LTP) is above the open, red below it, grey when they're equal.
- The LTP is a tag in the label column, in the candle's colour; before 9:15 AM it goes by the previous day's close
  instead. While the market is closed it reads *Close*.
- Left of the chart, a battery as tall as the chart shows where the LTP sits in today's range: empty at Today Low
  (0%), half full at the range's midpoint (50%), full at Today High (100%), with the % written on it. Its fill runs
  from red at 0% through orange and yellow (50%) to green at 100%. Pointing at it (or tabbing to it, or tapping it)
  gives the % to one decimal and how many points the LTP is above the low and below the high. It shows from 9:15 AM,
  once there is a candle; while the high and low are still level it reads 50%.
- Pointing at a line (or tabbing to it, or tapping it) shows its dates (e.g. the weeks' spans, when today's high and
  low were made) and its distance from the LTP in points and %.
- A 52-week level that isn't drawn is listed under the chart with its distance. Before 9:15 AM there is no candle
  yet, only the levels and the LTP.
- Today High's % turns into a green badge, and Today Low's into a red one, while it is within the
  [near threshold](#near-threshold) of the LTP (as in the table's Near To High / Low rows).
- On a narrow screen the labels drop the %, which is still in the pointer readout; a badged % stays.

## Top 3 OI

A card under the daily analysis lists the NIFTY strikes with the most open interest, CE and PE side by side:
**Rank**, **CE Strike**, **CE OI**, **PE Strike**, **PE OI**. It doesn't need a pasted sheet, and can be hidden (the
choice is remembered in this browser). The strikes are chosen and ranked as `angel_nifty_oi.py` does:

- The nearest NIFTY expiry still trading (an expiry day counts until 3:40 PM IST, then the next one takes over), and
  only strikes Angel's instrument list has both a CE and a PE for.
- When the table shown (pasted, dropped or opened by path; the selected sheet of a workbook) has positions that all
  have the same expiry, that expiry instead, and the header says so: *NIFTY 16 Dec (positions) · ATM …*. With two or
  more expiries in the table, or none, it stays the nearest. The Top 3 OI card, the candle chart's R / S bands and
  [Max CE / PE OI](#max-ce--pe-oi) always show the same expiry.
- If the positions' expiry isn't trading (after 3:40 PM on its expiry day, or Angel One doesn't list it), the card
  shows the nearest expiry instead, with a note saying why.
- **ATM** is the strike nearest the NIFTY 50 LTP (halfway between two, the higher). The ATM and 10 listed strikes
  either side of it are ranked: 21 strikes, 42 options. The card's header names them, e.g.
  *NIFTY 08 Dec · ATM 25,750 ± 10 (25,250 – 26,250)*. The range moves once NIFTY is more than a strike from its
  centre, so NIFTY hovering halfway between two strikes doesn't resubscribe on every tick.
- Rank 1 is the most OI of that side. Ties go to the lower strike. Each side is ranked on its own, so a row's CE
  and PE strikes are usually different.
- **Desc | Asc** orders the 3 by OI: *Desc* puts rank 1 (the most) at the top, *Asc* at the bottom. The choice is
  remembered in this browser.
- The OI is shown in lakhs (1 L = 1,00,000), to 2 decimals: 2,25,95,625 shows as *225.96 L*. Hovering a figure
  gives the OI as the feed sends it, unscaled (as `angel_nifty_oi.py` prints it).
- The OI moves on every tick. On Upstox it comes
  with each option's tick (`option_greeks` mode). On the Angel One fallback the options are in SnapQuote mode, and
  one REST quote fills in the ones its ticks haven't sent yet. An option with no OI yet is left out of the ranking,
  and a note says how many.
- When the market is closed, the last OI is shown with its time.

## Data sources

**Upstox** is the main source. The server holds one Upstox V3 market-data WebSocket with the NIFTY 50 index (full
mode: LTP with the day's open, high and low) and the option strikes of the pasted table, plus the ATM strikes of its
nearest expiry (with no sheet, of the Top 3 OI card's expiry, for the candle chart's SD lines) and the 21 strikes of
the [Top 3 OI](#top-3-oi) card (`option_greeks` mode: LTP, delta, IV and OI on
every tick), and loads daily candles from its historical-candle API (ten years per request). The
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
| GET | `/api/greeks/stream?expiries=27OCT2026&quotes=27OCT2026:22050PE&atm=27OCT2026` (one per page; `atm`, optional, also sends that expiry's ATM strikes) | — | server-sent events: `status` `{ state, message, source, angelLogin }` (greeks), `feed` `{ state, message }` (WebSocket), `greeks` `{ expiry, fetchedAt, strikes: { '22050PE': { delta, iv } } }`, `ltps` `{ expiry, ltps: { '22050PE': price \| null } }` (changed strikes only) |
| GET | `/api/daily/stream` | — | server-sent events: `status` `{ state, message, source, angelLogin }`, `daily` `{ symbol, updatedAt, date, ltp, today: { open, high, low, highAt, lowAt }, prevDay, prevWeek, currentWeek: { from, high, low }, prevGreen, prevRed, allTimeHigh, high52Week, low52Week, ema }` |
| GET | `/api/oi/stream?expiry=16DEC2026` | — | server-sent events: `status` `{ state, message, source, angelLogin }`, `oi` `{ expiry, requested, atm, eachSide, from, to, strikes, updatedAt, known: { CE, PE }, CE: [{ strike, oi }], PE: [{ strike, oi }] }` (the top 3 of each side, most OI first; `known` counts the strikes with an OI). `expiry` is optional: that expiry while it trades, else the nearest; `requested` echoes it (null without one), so `requested !== expiry` means the nearest stands in |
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
