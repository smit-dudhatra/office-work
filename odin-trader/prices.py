"""Live prices from Angel One, for display and safety checks only. This file places no orders.

Reuses the login details in the repo's .env and the contract list from ../angel_nifty_oi.py.
Everything network-related runs on a background thread; the screen only reads the results.
"""
import json
import logging
import os
import struct
import sys
import threading
import time
from datetime import datetime
from decimal import Decimal
from pathlib import Path

from core import IST, Contract, Quote

REPO = Path(__file__).resolve().parent.parent
sys.path.append(str(REPO))
from angel_nifty_oi import (MASTER_CACHE, WS_URL, load_instrument_master,  # noqa: E402
                            require_data, select_strikes)

EXCHANGE_TYPES = {'NSE': 1, 'NFO': 2}
SNAP_QUOTE = 3  # last price plus the best five bids and asks
PING_SECONDS = 10
SILENCE_SECONDS = 25  # The server answers every ping, so a longer silence means a dead feed.
MAX_FAILURES = 5


def parse_packet(packet):
    """Angel One SNAP_QUOTE packet -> ((exchange type, token), Quote), or None for anything else."""
    if len(packet) < 347 or packet[0] != SNAP_QUOTE:
        return None
    token = packet[2:27].split(b'\0', 1)[0].decode('ascii')
    stamp, ltp = struct.unpack_from('<qq', packet, 35)
    bids, asks = [], []
    for offset in range(147, 347, 20):
        is_buy, quantity, price, _ = struct.unpack_from('<HqqH', packet, offset)
        if quantity > 0 and price > 0:
            (bids if is_buy else asks).append(price)
    if ltp <= 0:
        return None
    quote = Quote(ltp, max(bids, default=None), min(asks, default=None),
                  datetime.fromtimestamp(stamp / 1000, IST))
    return (packet[1], token), quote


def read_contracts(rows, today):
    """Unexpired NSE futures and options, plus NSE shares, from Angel One's contract list."""
    found = []
    for row in rows:
        exchange, symbol = row.get('exch_seg'), str(row.get('symbol', ''))
        try:
            if exchange == 'NFO':
                expiry = datetime.strptime(row['expiry'], '%d%b%Y').date()
                if expiry < today:
                    continue
                parts = [row['name'], f'{expiry:%d %b %Y}'.upper()]
                strike = Decimal(0)
                if row['instrumenttype'].startswith('OPT'):
                    strike = Decimal(row['strike']) / 100
                    parts += [f'{strike.normalize():f}', symbol[-2:]]
                else:
                    parts.append('FUT')
                label, order = ' '.join(parts), (row['name'], expiry, strike, symbol)
            elif exchange == 'NSE' and symbol.endswith('-EQ'):
                label, order = row['name'], (row['name'], today, Decimal(0), symbol)
            else:
                continue
            contract = Contract(symbol, label, row['name'], exchange, str(row['token']),
                                int(row['lotsize']), int(Decimal(row['tick_size'])))
        except (KeyError, ValueError, ArithmeticError):
            continue
        if contract.lot_size > 0 and contract.tick_size > 0:
            found.append((order, contract))
    found.sort(key=lambda item: item[0])
    return {contract.symbol: contract for _, contract in found}


class AngelPrices:
    def __init__(self):
        self.status = 'Not connected'
        self.failed = False
        self.ready = threading.Event()  # set once contracts are loaded and the login is done
        self.default_symbols = []
        self._contracts, self._symbols = {}, {}
        self._wanted, self._quotes = set(), {}
        self._lock = threading.Lock()
        self._ws, self._connected, self._last_message = None, False, 0.0
        self._thread = None
        self._closing = threading.Event()

    # ---- For the screen and the engine ----

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self.failed = False
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def close(self):
        self._closing.set()
        if self._ws:
            self._ws.close()

    def contract(self, symbol):
        return self._contracts.get(symbol)

    def quote(self, symbol):
        """The latest price, or None unless the feed is alive right now."""
        with self._lock:
            return self._quotes.get(symbol) if self._is_live() else None

    @property
    def live(self):
        with self._lock:
            return self._is_live()

    def search(self, text, names, limit=60):
        """Contracts whose label has a word starting with each typed word, nearest expiry first."""
        typed = text.upper().split()
        found = []
        for contract in self._contracts.values():
            if contract.name in names:
                words = contract.label.split()
                if all(any(word.startswith(part) for word in words) for part in typed):
                    found.append(contract)
                    if len(found) == limit:
                        break
        return found

    def watch(self, symbol):
        contract = self._contracts[symbol]
        with self._lock:
            new = symbol not in self._wanted
            self._wanted.add(symbol)
        if new:
            self._send(1, [contract])

    def unwatch(self, symbol):
        with self._lock:
            self._wanted.discard(symbol)
            self._quotes.pop(symbol, None)
        self._send(0, [self._contracts[symbol]])

    # ---- Background thread ----

    def _is_live(self):
        return self._connected and time.monotonic() - self._last_message < SILENCE_SECONDS

    def _run(self):
        try:
            rows = None
            if not self.ready.is_set():
                self.status = 'Loading the contract list...'
                rows = load_instrument_master(MASTER_CACHE)
                contracts = read_contracts(rows, datetime.now(IST).date())
                self._symbols = {(EXCHANGE_TYPES[c.exchange], c.token): c.symbol
                                 for c in contracts.values()}
                self._contracts = contracts
            self.status = 'Logging in to Angel One...'
            headers = self._log_in(rows)
            self.ready.set()
            self._stream(headers)
        except RuntimeError as error:  # Raised by our own code, with a message safe to show.
            self._fail(str(error))
        except Exception as error:  # Library messages can contain login details: show the type only.
            self._fail(f'Price feed failed ({type(error).__name__}). Check the internet connection.')

    def _fail(self, message):
        self.status, self.failed = message, True

    def _log_in(self, rows):
        os.chdir(Path(__file__).resolve().parent)  # SmartApi makes a logs folder wherever it runs.
        import pyotp
        from dotenv import dotenv_values
        from SmartApi import SmartConnect
        logging.disable(logging.CRITICAL)  # The library can log login requests. Keep them private.
        settings = {**dotenv_values(REPO / '.env'), **os.environ}
        names = ('ANGEL_API_KEY', 'ANGEL_CLIENT_CODE', 'ANGEL_PIN', 'ANGEL_TOTP_SECRET')
        key, client, pin, secret = ((settings.get(name) or '').strip() for name in names)
        if not all((key, client, pin, secret)):
            raise RuntimeError(f'Set {", ".join(names)} in {REPO / ".env"}')
        api = SmartConnect(api_key=key, timeout=20)
        login = require_data(api.generateSession(client, pin, pyotp.TOTP(secret).now()), 'Login')
        if rows is not None:
            self.default_symbols = self._near_the_money(api, rows)
        return {'Authorization': login['jwtToken'], 'x-api-key': key, 'x-client-code': client,
                'x-feed-token': api.getfeedToken()}

    @staticmethod
    def _near_the_money(api, rows):
        """A starting watch list: the three NIFTY strikes nearest the index, CE and PE."""
        index = next(row for row in rows if row.get('exch_seg') == 'NSE'
                     and str(row.get('symbol', '')).upper() == 'NIFTY 50')
        quote = require_data(api.ltpData('NSE', index['symbol'], str(index['token'])), 'NIFTY price')
        _, _, pairs = select_strikes(rows, Decimal(str(quote['ltp'])), datetime.now(IST), 1)
        return [row['symbol'] for pair in pairs.values() for row in pair]

    def _stream(self, headers):
        import websocket
        failures = 0
        while not self._closing.is_set():
            outcome = {'received': False, 'refused': ''}

            def on_open(ws):
                with self._lock:
                    self._connected, self._last_message = True, time.monotonic()
                    wanted = [self._contracts[symbol] for symbol in self._wanted]
                self.status = 'Live prices: connected'
                self._send(1, wanted)

            def on_message(ws, message):
                with self._lock:
                    self._last_message = time.monotonic()
                if isinstance(message, str):
                    if '"errorCode"' in message:
                        outcome['refused'] = 'Angel One refused the price request.'
                        ws.close()
                    return
                try:
                    parsed = parse_packet(message)
                except (ValueError, OverflowError, OSError, struct.error):
                    return
                if parsed:
                    outcome['received'] = True
                    symbol = self._symbols.get(parsed[0])
                    with self._lock:
                        if symbol in self._wanted:
                            self._quotes[symbol] = parsed[1]

            def on_error(ws, error):
                code = getattr(error, 'status_code', None)
                if code in (401, 403):
                    outcome['refused'] = 'Angel One ended the login. Press Reconnect.'
                elif code == 429:
                    outcome['refused'] = ('Angel One allows only 3 live feeds at once. Close another '
                                          'script that uses it, then press Reconnect.')

            self._ws = websocket.WebSocketApp(WS_URL, header=headers, on_open=on_open,
                                              on_message=on_message, on_error=on_error)
            ended = threading.Event()
            threading.Thread(target=self._ping, args=(self._ws, ended), daemon=True).start()
            try:
                self._ws.run_forever(ping_interval=20, ping_timeout=10)
            finally:
                ended.set()
                with self._lock:
                    self._connected = False
                    self._quotes.clear()  # Never show or trade on a price from before a break.
            if self._closing.is_set():
                return
            if outcome['refused']:
                raise RuntimeError(outcome['refused'])
            failures = 1 if outcome['received'] else failures + 1
            if failures > MAX_FAILURES:
                raise RuntimeError('The price feed keeps failing. Check the internet, then press Reconnect.')
            self.status = 'Price feed lost. Reconnecting...'
            self._closing.wait(min(2 ** failures, 30))

    @staticmethod
    def _ping(ws, ended):
        import websocket
        while not ended.wait(PING_SECONDS):
            try:
                ws.send('ping')
            except (websocket.WebSocketException, OSError):
                pass  # run_forever notices the broken connection itself.

    def _send(self, action, contracts):
        """Subscribe (1) or unsubscribe (0). Does nothing while offline: on_open subscribes to all."""
        import websocket
        with self._lock:
            connected = self._connected
        if not connected or not contracts:
            return
        tokens = {}
        for contract in contracts:
            tokens.setdefault(EXCHANGE_TYPES[contract.exchange], []).append(contract.token)
        message = {'correlationID': 'tradedesk1', 'action': action, 'params': {
            'mode': SNAP_QUOTE,
            'tokenList': [{'exchangeType': kind, 'tokens': ids} for kind, ids in tokens.items()]}}
        try:
            self._ws.send(json.dumps(message))
        except (websocket.WebSocketException, OSError):
            pass
