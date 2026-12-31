# ODIN Front Screen and Trade Bot: Plan

Goal: one project with two ways to send an order to the ODIN Client:

1. **Front screen:** your own Windows app, where you place orders by hand and watch live prices.
2. **Trade bot:** takes BUY/SELL signals from a backend script, with nobody at the screen.

Both use the same safety checks, and the same order sender, which presses ODIN's keys the way a
person would.

Status (2026-12-30): **phase 2a is built** and runs in practice mode only, with fake money. Nothing
touches ODIN until you say so. **Phase 4 has started:** `odin_form.py` can fill in ODIN's open order
form and read it back, but cannot submit it. You reported that it worked on the real form.
**Phase 5 has started:** `real_order.py` fills in the open form, checks it and clicks Submit once.
On 2026-12-30 this worked on the real form, but ODIN asked a question about the price range and that
order was not sent. The bot now answers that one question itself.
**Opening the form is built but not yet tried on ODIN:** `odin_watch.py` finds the contract in the
market watch, selects it and sends F1 or F2 to that list. Until that works on the real ODIN, you
still open the form yourself before running `real_order.py`.
**Measuring the speed is built but not yet tried on ODIN:** `odin_timing.py` measures how fast the
form takes a new strike, and cannot submit. It has only been tested on a fake form so far.
To start the practice app: `python D:\office-work\odin-trader\app.py`

---

## 1. Decisions so far

| Question      | Decision                           | What it means for the design                                             |
| ------------- | ---------------------------------- | ------------------------------------------------------------------------ |
| Account       | Your own account only              | One client code. The bot refuses to trade if a different one is showing. |
| Route         | Key presses into ODIN, no API      | No API key needed. The API stays a later option.                         |
| Peak speed    | Several orders within a minute     | Orders wait in a queue. Real speed must be measured (phase 4).           |
| Speed target  | Signal to order sent: under 0.5 s  | The app now sends at once. ODIN's own delay is still unknown.            |
| Contracts     | Any strike, at any time            | Best case: change the strike in an open order form (test it first).      |
| PC            | Separate PC, used only for the bot | Nobody touches it in market hours. It stays on, awake and unlocked.      |
| Signal script | Not built yet                      | We define the signal format first (section 3).                           |
| Front screen  | Windows desktop app in Python      | Your own name and design, without ODIN's logo or files.                  |
| Prices        | Live market prices                 | They come from Angel One or Upstox, not from ODIN (section 2).           |

Other routes considered on 2026-12-30:

| Route                                     | Outcome    | Why                                                                                                 |
| ----------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------- |
| Copy ODIN's own private connection        | Ruled out  | Undocumented, likely breaks the ODIN and broker terms, and a wrong guess could place a wrong order. |
| Angel One or Upstox order API             | Not chosen | Trades stay with "Your Broking Firm".                                                               |
| Official ODIN API via "Your Broking Firm" | Fallback   | Used only if key presses turn out too slow or unreliable (after phase 4).                           |

---

## 2. How it works

### The parts

```
 Front screen (you)         Backend script (automatic)
        |                            |
        +-------------+--------------+
                      |
                      v
         Safety checks and one queue
                      |
                      v
                Order sender
                 /         \
        practice mode     real mode
        (fake fills)      (presses ODIN's keys)
```

- **Practice mode is the default.** Real mode does not exist until phase 4, and the screen always
  shows clearly which mode is on.
- **One queue for both.** You and the bot can never press keys in ODIN at the same moment.

### What the front screen shows

| Area         | Content                                                               |
| ------------ | --------------------------------------------------------------------- |
| Market watch | Your chosen contracts with live prices                                |
| Order form   | Buy/sell, contract, quantity, limit price, with shortcut keys         |
| Order list   | Every order and its state: waiting, placed, rejected, refused, unsure |
| Status bar   | Practice or real, price feed on/off, ODIN ready or not, stop button   |

### Where the prices come from

Prices come from your Angel One or Upstox data connection. They are used for display and for the
"distance of price from market" check. **ODIN stays the only truth for orders, fills and
positions.** If the price feed stops or goes stale, the screen says so and new orders are blocked.

Contract names differ between brokers, so each contract must be matched to its ODIN name once.
An unmatched contract cannot be traded.

### The path of one order

```
 Front screen or backend script
      |
      |  order
      v
+------------------+   refused   +------------------------+
| Safety checks    | ----------> | Log it, tell the       |
| (section 4)      |             | script why             |
+------------------+             +------------------------+
      | accepted
      v
+------------------+   too old   +------------------------+
| Queue            | ----------> | Do not place it.       |
| one at a time    |             | Log and alert          |
+------------------+             +------------------------+
      |
      v
+------------------+
| Bring ODIN to    |
| front, open the  |
| order form, fill |
+------------------+
      |
      v
+------------------+   no        +------------------------+
| Read form back.  | ----------> | Cancel the form,       |
| Does it match?   |             | STOP, alert            |
+------------------+             +------------------------+
      | yes
      v
+------------------+   unsure    +------------------------+
| Submit, then     | ----------> | STOP, alert.           |
| check order book |             | Never retry by itself  |
+------------------+             +------------------------+
      | placed or rejected
      v
 Log the result, tell the script, take the next signal
```

**The most important rule:** if the bot cannot tell whether an order went through, it stops and
alerts you. It never tries again by itself, because that could buy or sell twice.

---

## 3. The signal

The backend script sends each signal to the bot as a local web request and gets an immediate
answer: accepted, or refused with a reason.

| Field        | Example                                 | Why it is needed                                              |
| ------------ | --------------------------------------- | ------------------------------------------------------------- |
| Signal ID    | A unique number                         | The same ID is never placed twice.                            |
| Time created | 10:15:03                                | Lets the bot spot old signals.                                |
| Valid for    | 20 seconds                              | A late signal is dropped, not placed at a bad price.          |
| Action       | BUY or SELL                             |                                                               |
| Purpose      | Entry or exit                           | A missed exit is more serious, so it alerts louder.           |
| Instrument   | Exchange, symbol, expiry, strike, CE/PE | Must identify exactly one contract.                           |
| Quantity     | In units, not lots                      | One fixed meaning avoids lot-size mistakes.                   |
| Order type   | Limit                                   | Version 1 is limit only, so a delay cannot fill at any price. |
| Price        | 125.50                                  | The limit price.                                              |
| Product type | Intraday or carry-forward               | Must match the choice in ODIN's order form.                   |

If the script runs on a different PC, the bot accepts signals only from that PC and only with a
secret key. The bot is never opened to the internet.

---

## 4. Safety limits

The bot refuses any signal that breaks a limit. **You choose the numbers.** Until then,
`limits.json` holds low placeholder values. The daily order and loss limits still let you send
orders that only reduce an open position, so you are never locked into one.

| Limit                         | Your value                                             |
| ----------------------------- | ------------------------------------------------------ |
| Allowed instruments           | to decide                                              |
| Maximum quantity per order    | to decide                                              |
| Maximum value per order       | to decide                                              |
| Maximum orders per minute     | to decide after phase 4                                |
| Maximum orders per day        | to decide                                              |
| Maximum daily loss            | to decide                                              |
| Trading hours                 | to decide                                              |
| Distance of price from market | 5%, but only for buys above and sells below the market |

Also always on:

- **Stop button** that blocks all new orders at once.
- **Automatic stop** if ODIN closes, logs out, loses connection or shows an unknown popup.
- **After a restart** the bot stays stopped until ODIN's order book has been compared with its log.

Two limits to understand:

- **Stopping does not close open positions.** In version 1 the bot stops placing orders, and you
  decide what to do with the positions you already hold.
- **The daily loss limit depends on reading ODIN correctly.** Until that is proven, the quantity
  and order-count limits are the real protection.

---

## 5. When a person is still needed

- Logging in to ODIN each morning. The bot does not store your password.
- Any time the bot stops because it is unsure.
- Windows or ODIN updates, which can change how the screen behaves.

---

## 6. What we know about ODIN, and what we don't

Known (from reading window types only; nothing was clicked, typed or ordered):

- This PC runs ODIN Client 10.0.5.0 from "Your Broking Firm".
- It uses standard Windows text boxes, dropdowns and lists, so filling and reading them looks feasible.
- It runs as administrator, so the bot must too.
- **Keys (from you):** F1 or + opens the buy form, F2 or - the sell form, F4 a new market watch.
  A contract is added with NSE, O, OPTIDX, NIFTY, 05JAN2027, 26400, CE.
- **Enter in the order form places the order straight away**, unless the price is outside ODIN's
  "LTP Based Price Band". Then ODIN asks "Do you want to Submit?" (Yes/No), and you report that a
  second message follows. Its text is not known yet, so the bot stops there.
- **The form stays open after submitting**, so a stray extra Enter would place a second order. The
  bot never presses Enter. It clicks the exact button it has recognised.
- **Every field of the order form can be read**, so the bot can check the whole order before it is
  sent. Quantity is in units (65), not lots.
- The form opens with one lot and a price close to the market, so an accidental Enter would
  probably buy at once.

Because of this, the bot types digits directly into the quantity and price boxes instead of
pressing keys for whichever window is in front. The digits cannot end up in another window.

Not known yet:

- The text of ODIN's second message after the price question.
- How your market watch names contracts, and how to add a missing contract automatically. You chose
  automatic adding; it comes after opening the form works.
- Whether ODIN really switches contract when the bot changes the strike in an open form, and how
  fast (`odin_timing.py` tests this).
- Whether the bot can read the market watch and the order book.
- How many seconds a complete order takes.
- Whether ODIN on the separate PC needs any setup by "Your Broking Firm".

---

## 7. Permission

Since April 2026, SEBI's retail algo rules require automated orders to go through the broker with
an exchange-issued Algo ID. Orders placed by key presses would probably look like manual orders,
with no Algo ID.

How the rules treat a key-press bot is **not confirmed**. The NSE FAQ could not be opened when this
plan was written. On 2026-12-30 you said that "Your Broking Firm" agrees. Keep that agreement in writing,
including whether these orders need an Algo ID.

Questions to send "Your Broking Firm":

1. May I use my own program to enter orders in ODIN Client automatically, for my own account only?
2. Does this need registration or an Algo ID, and how would the orders be tagged?
3. Is there a limit on orders per second or per day?
4. Do you offer the ODIN order API to clients? What does it cost, and how do I apply?
5. Can I run ODIN Client on a second PC?

---

## 8. Phases

| Phase                     | What happens                                                                              | Touches ODIN?             | Done when                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------- |
| 1. Prepare                | You write down your key sequence and message "Your Broking Firm". We agree the limits.    | No                        | Sections 3 and 4 are filled in                                                      |
| 2a. Core and front screen | Safety checks, queue, log, stop button, and the app with live prices. Practice mode only. | No                        | You can place practice orders, and bad, duplicate and old ones are refused in tests |
| 2b. Signal input          | The backend script can send orders into the same queue. Still practice mode only.         | No                        | A test script's signals show up in the front screen                                 |
| 3. Practice window        | The bot types into a fake order form we build, including popups and errors.               | No                        | It never submits a wrong form and always stops when unsure                          |
| 4. Fill, don't submit     | The bot fills ODIN's real order form, reads it back and cancels. We measure the speed.    | Yes, with your permission | 50 fills in a row with no mistakes                                                  |
| 5. First real order       | One order of the smallest size while you watch.                                           | Yes, real money           | "Your Broking Firm" has agreed in writing, and the order book check is correct      |
| 6. Supervised             | Small real orders for several days while you watch.                                       | Yes, real money           | No unexplained stops or mismatches                                                  |
| 7. Unattended             | Runs alone with low limits, raised slowly.                                                | Yes, real money           | You are comfortable with the results                                                |

**Decision after phase 4:** if the measured speed cannot handle your busiest minute, we either
reduce the number of orders or move to the API. Only the key-pressing part would change.

---

## 9. Technology

- **Python**, like the other scripts in this repo.
- **Tkinter** for the front screen. It comes with Python, so there is nothing extra to install.
- **Live prices** come from Angel One and reuse code from `angel_nifty_oi.py`. Angel One allows
  about 3 live feeds at once, shared with the other scripts in this repo.
- Runs on the same PC as ODIN, as administrator.
- A log file of every signal, decision and result, kept for each day.
- Alerts to your phone (method to decide).

---

## 10. Still to decide

1. The exact keys you press for one order, from start to finish.
2. The safety limit values in section 4.
3. How you want to be alerted.
4. What the strategy is, and what data the backend script uses to create signals. This is a
   separate piece of work from the bot.

Decided on 2026-12-30: live prices come from Angel One, and the front screen runs on your own PC,
sending orders over the local network to the separate ODIN PC.

---

## Sources

- SEBI circular, September 2025: https://www.sebi.gov.in/sebi_data/attachdocs/sep-2025/1759232056254.pdf
- NSE retail algo FAQ (not opened yet): https://nsearchives.nseindia.com/web/sites/default/files/inline-files/FAQ_Retail_Algo_03112025_NSE.pdf
- Fyers summary of the April 2026 rules: https://support.fyers.in/portal/en/kb/articles/what-are-the-new-sebi-rules-for-retail-algo-trading-from-april-01-2026
