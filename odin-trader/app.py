"""TradeDesk: your own trading screen. PRACTICE MODE ONLY: fake money, no connection to ODIN.

Run:     python D:\\office-work\\odin-trader\\app.py
Tests:   python -m unittest test_core          (from the odin-trader folder)
Limits:  edit limits.json, then restart the app
Data:    data/orders-<date>.jsonl has every order and what happened to it

Keys:    F1 buy    F2 sell    F3 orders    F4 market watch    F12 stop
         Insert add a contract    Delete remove a contract, or cancel the selected order

Practice mode keeps things simple: an order fills completely once the live price reaches it, and
brokerage, taxes and margin are not included. Each day starts with no positions.
"""
import ctypes
import json
import msvcrt
import sys
import tkinter as tk
from pathlib import Path
from tkinter import font as tkfont
from tkinter import messagebox, ttk

from core import BUY, SELL, Engine, Limits, Order, PracticeSender, rupees, to_paise
from prices import AngelPrices

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data'
REFRESH_MS = 250
BLUE, RED, GREEN, AMBER, GREY = '#1d4ed8', '#c62828', '#1b7f3b', '#ffb300', '#5f6b7a'
STATUS_COLOURS = {'filled': GREEN, 'refused': RED, 'rejected': RED, 'unsure': RED,
                  'expired': GREY, 'cancelled': GREY}


class App:
    def __init__(self, root, prices, data=DATA):
        self.root, self.prices, self.data = root, prices, data
        self.limits = Limits.load(HERE / 'limits.json')
        self.engine = Engine(self.limits, prices, PracticeSender(), data)
        self.watchlist_ready = False
        self._build()
        self._tick()

    # ---- Layout ----

    def _build(self):
        root = self.root
        root.title('TradeDesk (practice)')
        root.minsize(860, 560)
        style = ttk.Style(root)
        style.theme_use('clam')
        text = tkfont.nametofont('TkDefaultFont')
        text.configure(family='Segoe UI', size=10)
        self.bold = text.copy()
        self.bold.configure(weight='bold')
        style.configure('Treeview', rowheight=text.metrics('linespace') + 10)
        style.configure('Treeview.Heading', font=self.bold)
        pad = {'padx': 10, 'pady': 6}

        banner = tk.Frame(root, bg=AMBER)
        banner.pack(fill='x')
        tk.Label(banner, text='PRACTICE MODE: fake money, nothing is sent to ODIN', bg=AMBER,
                 font=self.bold).pack(side='left', **pad)
        self.stop_button = tk.Button(banner, width=20, relief='flat', fg='white', font=self.bold,
                                     command=self.toggle_stop)
        self.stop_button.pack(side='right', **pad)

        # Packed before the tables so that they stay visible in a small window.
        bottom = ttk.Frame(root)
        bottom.pack(side='bottom', fill='x')
        self.reconnect_button = ttk.Button(bottom, text='Reconnect', command=self.prices.start)
        self.feed_label = ttk.Label(bottom)
        self.feed_label.pack(side='left', **pad)
        self.summary_label = ttk.Label(bottom, font=self.bold)
        self.summary_label.pack(side='right', **pad)
        self.message = tk.Label(root, anchor='w', justify='left', bg='#eef1f5')
        self.message.pack(side='bottom', fill='x', ipady=4)
        self.say('Select a contract, then press F1 to buy or F2 to sell.')

        bar = ttk.Frame(root)
        bar.pack(fill='x', padx=10, pady=(8, 0))
        ttk.Label(bar, text='Market watch', font=self.bold).pack(side='left')
        ttk.Button(bar, text='Add contract (Insert)', command=self.add_contract).pack(side='right')
        for side, key, colour in ((SELL, 'F2', RED), (BUY, 'F1', BLUE)):
            tk.Button(bar, text=f'{side} ({key})', bg=colour, fg='white', relief='flat', width=10,
                      font=self.bold, command=lambda s=side: self.open_order(s)
                      ).pack(side='right', padx=(0, 8))

        self.watch = self._table(root, (('Contract', 280), ('Bid', 100), ('Ask', 100),
                                        ('Last price', 110), ('Price time', 110)), height=8)
        self.tabs = ttk.Notebook(root)
        self.tabs.pack(fill='both', expand=True, padx=10, pady=(4, 8))
        self.order_table = self._table(self.tabs, (
            ('Time', 90), ('Contract', 240), ('Side', 60), ('Qty', 60), ('Price', 90),
            ('Filled at', 90), ('Status', 90), ('Reason', 320)), height=8, pack=False)
        self.position_table = self._table(self.tabs, (
            ('Contract', 280), ('Net qty', 90), ('Average', 110), ('Last price', 110),
            ('P&L', 120)), height=8, pack=False)
        self.tabs.add(self.order_table.master, text='Orders (F3)')
        self.tabs.add(self.position_table.master, text='Positions')
        for status, colour in STATUS_COLOURS.items():
            self.order_table.tag_configure(status, foreground=colour)
        self.position_table.tag_configure('profit', foreground=GREEN)
        self.position_table.tag_configure('loss', foreground=RED)

        root.bind('<F1>', lambda e: self.open_order(BUY))
        root.bind('<F2>', lambda e: self.open_order(SELL))
        root.bind('<F3>', lambda e: (self.tabs.select(0), self._focus(self.order_table)))
        root.bind('<F4>', lambda e: self._focus(self.watch))
        root.bind('<F12>', lambda e: self.stop())
        root.bind('<Insert>', lambda e: self.add_contract())
        self.watch.bind('<Delete>', lambda e: self.remove_contract())
        self.order_table.bind('<Delete>', lambda e: self.cancel_order())

    @staticmethod
    def _table(parent, columns, height, pack=True):
        frame = ttk.Frame(parent)
        table = ttk.Treeview(frame, columns=[name for name, _ in columns], show='headings',
                             height=height, selectmode='browse')
        for name, width in columns:
            left = name in ('Contract', 'Reason', 'Status', 'Side', 'Time')
            anchor = 'w' if left else 'e'
            table.heading(name, text=name, anchor=anchor)
            table.column(name, width=width, minwidth=50, anchor=anchor,
                         stretch=name in ('Contract', 'Reason'))
        scroll = ttk.Scrollbar(frame, command=table.yview)
        table.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        table.pack(side='left', fill='both', expand=True)
        if pack:
            frame.pack(fill='both', expand=True, padx=10, pady=6)
        return table

    @staticmethod
    def _focus(table):
        table.focus_set()
        if table.get_children() and not table.selection():
            first = table.get_children()[0]
            table.selection_set(first)
            table.focus(first)

    def say(self, text, colour='black'):
        self.message.configure(text='  ' + text, fg=colour)

    # ---- Regular refresh ----

    def _tick(self):
        try:
            self._step()
        finally:
            self.root.after(REFRESH_MS, self._tick)

    def _step(self):
        try:
            if not self.watchlist_ready and self.prices.ready.is_set():
                self._load_watchlist()
            self.engine.step()
            self._refresh()
        except Exception as error:
            # For example a full disk: without a reliable order log, trading must not go on.
            self.engine.stop_reason = f'Internal error ({type(error).__name__}: {error})'
            self.say(self.engine.stop_reason, RED)

    def send_now(self):
        """Send waiting orders at once instead of at the next refresh. Call it after every submit."""
        self._step()
        if self.engine.has_waiting() and not self.engine.stop_reason:
            self.root.after(1, self.send_now)  # One at a time, so the stop button works in between.

    def _refresh(self):
        price = lambda paise: '-' if paise is None else rupees(paise)
        rows = {}
        for symbol in self.watch.get_children():
            quote, label = self.prices.quote(symbol), self.prices.contract(symbol).label
            rows[symbol] = ((label, price(quote.bid), price(quote.ask), price(quote.ltp),
                             f'{quote.time:%H:%M:%S}') if quote else (label, '-', '-', '-', '-'), '')
        self._fill(self.watch, rows)

        rows = {o.id: ((o.created[11:19], o.label, o.side, o.quantity, price(o.price),
                        price(o.fill_price), o.status, o.reason), o.status)
                for o in self.engine.orders.values()}
        self._fill(self.order_table, rows, newest_first=True)

        rows = {}
        for position in self.engine.positions().values():
            quote = self.prices.quote(position.symbol)
            pnl = position.pnl(quote.ltp if quote else 0) if quote or not position.net else None
            tag = '' if not pnl else 'profit' if pnl > 0 else 'loss'
            rows[position.symbol] = ((position.label, position.net, price(position.average),
                                      price(quote.ltp if quote else None), price(pnl)), tag)
        self._fill(self.position_table, rows)

        pnl = self.engine.day_pnl()
        self.summary_label.configure(
            text=f'Orders today: {self.engine.orders_today()} of {self.limits.max_orders_per_day}'
                 f'     P&L today: {price(pnl)}',
            foreground='black' if not pnl else GREEN if pnl > 0 else RED)
        self.feed_label.configure(text=self.prices.status,
                                  foreground=GREEN if self.prices.live else RED)
        if self.prices.failed and not self.reconnect_button.winfo_ismapped():
            self.reconnect_button.pack(side='left', padx=(10, 0), pady=6, before=self.feed_label)
        elif not self.prices.failed and self.reconnect_button.winfo_ismapped():
            self.reconnect_button.pack_forget()
        stopped = bool(self.engine.stop_reason)
        self.stop_button.configure(text='STOPPED: resume' if stopped else 'STOP (F12)',
                                   bg=GREY if stopped else RED)

    @staticmethod
    def _fill(table, rows, newest_first=False):
        """Update rows in place, so the selection and scroll position survive."""
        for item in set(table.get_children()) - set(rows):
            table.delete(item)
        for item, (values, tag) in rows.items():
            if table.exists(item):
                if table.item(item, 'values') != tuple(str(value) for value in values):
                    table.item(item, values=values, tags=(tag,))
            else:
                table.insert('', 0 if newest_first else 'end', iid=item, values=values, tags=(tag,))

    # ---- Market watch ----

    def _load_watchlist(self):
        self.watchlist_ready = True
        path = self.data / 'watchlist.json'
        saved = json.loads(path.read_text(encoding='utf-8')) if path.exists() else []
        # Expired contracts are no longer known, so they drop out here.
        symbols = [s for s in saved if self.prices.contract(s)] or self.prices.default_symbols
        held = [p.symbol for p in self.engine.positions().values() if p.net]
        for symbol in dict.fromkeys([*symbols, *held]):
            self._watch(symbol)
        self._focus(self.watch)

    def _watch(self, symbol):
        contract = self.prices.contract(symbol)
        if contract and not self.watch.exists(symbol):
            self.watch.insert('', 'end', iid=symbol, values=(contract.label, '-', '-', '-', '-'))
            self.prices.watch(symbol)

    def _save_watchlist(self):
        path = self.data / 'watchlist.json'
        path.write_text(json.dumps(list(self.watch.get_children())), encoding='utf-8')

    def add_contract(self):
        if not self.watchlist_ready:
            self.say('Still connecting. Try again once live prices are on.', RED)
            return
        window, frame = self._dialog('Add contract')
        ttk.Label(frame, text='Type part of the name, for example: NIFTY 26000 CE').pack(anchor='w')
        typed = tk.StringVar()
        entry = ttk.Entry(frame, textvariable=typed, width=48)
        entry.pack(fill='x', pady=6)
        results = tk.Listbox(frame, height=14, activestyle='none', exportselection=False)
        results.pack(fill='both', expand=True)
        ttk.Label(frame, foreground=GREY, text='Enter adds, Esc closes. Only names in the allowed '
                                               'list are shown.').pack(anchor='w', pady=(6, 0))
        found = []

        def search(*_):
            found[:] = self.prices.search(typed.get(), self.limits.allowed_names)
            results.delete(0, 'end')
            results.insert('end', *(contract.label for contract in found))
            results.selection_set(0)

        def move(step):
            if found:
                chosen = (results.curselection() or (0,))[0] + step
                chosen = max(0, min(len(found) - 1, chosen))
                results.selection_clear(0, 'end')
                results.selection_set(chosen)
                results.see(chosen)
            return 'break'

        def add(_=None):
            if found and results.curselection():
                contract = found[results.curselection()[0]]
                self._watch(contract.symbol)
                self._save_watchlist()
                self.watch.selection_set(contract.symbol)
                self.watch.focus(contract.symbol)
                self.watch.see(contract.symbol)
                window.destroy()
                self.watch.focus_set()

        typed.trace_add('write', search)
        entry.bind('<Down>', lambda e: move(1))
        entry.bind('<Up>', lambda e: move(-1))
        window.bind('<Return>', add)
        results.bind('<Double-Button-1>', add)
        search()
        entry.focus_set()

    def remove_contract(self):
        for symbol in self.watch.selection():
            position = self.engine.positions().get(symbol)
            busy = any(o.symbol == symbol and o.status in ('waiting', 'placed')
                       for o in self.engine.orders.values())
            if busy or (position and position.net):
                self.say('This contract has an open order or position, so its price is still needed.', RED)
                continue
            neighbour = self.watch.next(symbol) or self.watch.prev(symbol)
            self.watch.delete(symbol)
            if neighbour:
                self.watch.selection_set(neighbour)
                self.watch.focus(neighbour)
            self.prices.unwatch(symbol)
            self._save_watchlist()

    # ---- Orders ----

    def open_order(self, side):
        if not self.watch.selection():
            self.say('Select a contract in the market watch first.', RED)
            return
        contract = self.prices.contract(self.watch.selection()[0])
        quote = self.prices.quote(contract.symbol)
        colour = BLUE if side == BUY else RED
        window, frame = self._dialog(f'{side} {contract.label}')
        tk.Label(frame, text=f'{side}  {contract.label}', bg=colour, fg='white', font=self.bold,
                 anchor='w', padx=10, pady=8).grid(row=0, column=0, columnspan=2, sticky='ew')
        live = ttk.Label(frame)
        live.grid(row=1, column=0, columnspan=2, sticky='w', pady=8)
        quantity, price = tk.StringVar(value=str(contract.lot_size)), tk.StringVar()
        if quote:
            start = (quote.ask if side == BUY else quote.bid) or quote.ltp
            price.set(f'{start / 100:.2f}')
        entries = []
        for row, (name, variable) in enumerate((
                (f'Quantity (lot size {contract.lot_size})', quantity),
                (f'Limit price (step {rupees(contract.tick_size)})', price)), start=2):
            ttk.Label(frame, text=name).grid(row=row, column=0, sticky='w', padx=(0, 12), pady=4)
            entry = ttk.Entry(frame, textvariable=variable, width=16, justify='right')
            entry.grid(row=row, column=1, sticky='e', pady=4)
            entries.append(entry)
        value = ttk.Label(frame)
        value.grid(row=4, column=0, columnspan=2, sticky='w', pady=4)
        error = ttk.Label(frame, foreground=RED, wraplength=360, justify='left')
        error.grid(row=5, column=0, columnspan=2, sticky='w')

        def submit(_=None):
            try:
                units, limit = int(quantity.get()), to_paise(price.get())
            except ValueError:
                error.configure(text='Enter a whole number for quantity and a valid price.')
                return
            order = self.engine.submit(Order(contract.symbol, side, units, limit))
            if order.status == 'refused':
                error.configure(text=f'Refused: {order.reason}')
                return
            self.tabs.select(0)
            self.say(f'Sent for practice: {side} {units} {contract.label} at {rupees(limit)}')
            window.destroy()
            self.watch.focus_set()
            self.send_now()

        def refresh():
            if not window.winfo_exists():
                return
            now = self.prices.quote(contract.symbol)
            live.configure(text='No live price' if now is None else
                           f'Bid {rupees(now.bid) if now.bid else "-"}     '
                           f'Ask {rupees(now.ask) if now.ask else "-"}     Last {rupees(now.ltp)}')
            try:
                value.configure(text=f'Order value: {rupees(int(quantity.get()) * to_paise(price.get()))}')
            except ValueError:
                value.configure(text='Order value: -')
            window.after(REFRESH_MS, refresh)

        tk.Button(frame, text=f'{side} (Enter)', bg=colour, fg='white', relief='flat',
                  font=self.bold, command=submit).grid(row=6, column=0, columnspan=2, sticky='ew',
                                                       pady=(10, 0))
        window.bind('<Return>', submit)
        refresh()
        entries[0].focus_set()
        entries[0].select_range(0, 'end')

    def cancel_order(self):
        for order_id in self.order_table.selection():
            self.engine.cancel(order_id)
            self.say(f'Order is now: {self.engine.orders[order_id].status}')

    def stop(self):
        if not self.engine.stop_reason:
            self.engine.stop('Stopped by you')
            self.say('Stopped. New orders are blocked. Open orders and positions are not touched.', RED)

    def toggle_stop(self):
        if not self.engine.stop_reason:
            self.stop()
        elif messagebox.askyesno('Resume?', f'Trading was stopped: {self.engine.stop_reason}\n\n'
                                            'Allow new orders again?', parent=self.root):
            self.engine.resume()
            self.say(self.engine.stop_reason or 'New orders are allowed again.')

    def _dialog(self, title):
        window = tk.Toplevel(self.root)
        window.title(title)
        window.transient(self.root)
        window.geometry(f'+{self.root.winfo_rootx() + 120}+{self.root.winfo_rooty() + 90}')
        window.bind('<Escape>', lambda e: (window.destroy(), self.watch.focus_set()))
        frame = ttk.Frame(window, padding=14)
        frame.pack(fill='both', expand=True)
        window.grab_set()  # One window at a time, so keys cannot reach the wrong one.
        window.focus_set()
        return window, frame


def main():
    ctypes.windll.shcore.SetProcessDpiAwareness(1)  # Sharp text on scaled displays.
    root = tk.Tk()
    root.withdraw()
    DATA.mkdir(exist_ok=True)
    lock = (DATA / 'app.lock').open('w')
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        messagebox.showerror('TradeDesk', 'TradeDesk is already open.')
        sys.exit(1)
    prices = AngelPrices()
    try:
        App(root, prices)
    except ValueError as error:
        messagebox.showerror('TradeDesk', str(error))
        sys.exit(1)
    prices.start()
    root.deiconify()
    root.mainloop()
    prices.close()


if __name__ == '__main__':
    main()
