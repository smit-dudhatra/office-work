"""Order engine: safety checks, one queue, practice exchange and the daily order log.

Knows nothing about the screen or the price feed's details, and nothing here can reach ODIN.
Call it from one thread only. All prices are whole paise, so no rounding errors can build up.

An order moves through these states:

  waiting -> sending -> placed -> filled
  refused    broke a safety limit, never sent
  expired    waited too long, never sent
  rejected   the exchange said no
  cancelled  cancelled by the user, or by the market closing
  unsure     nobody knows whether it went through: the engine stops and never retries
"""
import json
import os
from dataclasses import asdict, dataclass, field
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from pathlib import Path
from uuid import uuid4

IST = timezone(timedelta(hours=5, minutes=30))
BUY, SELL = 'BUY', 'SELL'
ACTIVE = ('waiting', 'sending', 'placed')
MARKET = 0  # the price of a market order: it fills at whatever the market offers
CLOCK_SKEW_SECONDS = 5


def now_ist():
    return datetime.now(IST)


def to_paise(value):
    """Rupees as text or a number -> whole paise. Raises ValueError if that is not exact."""
    try:
        paise = Decimal(str(value).strip().replace(',', '')) * 100
    except InvalidOperation:
        raise ValueError(f'"{value}" is not a valid amount') from None
    if not paise.is_finite() or paise != paise.to_integral_value():
        raise ValueError(f'"{value}" is not a valid amount')
    return int(paise)


def rupees(paise):
    return f'{paise / 100:,.2f}'


@dataclass(frozen=True)
class Contract:
    symbol: str
    label: str
    name: str
    exchange: str
    token: str
    lot_size: int
    tick_size: int  # paise


@dataclass(frozen=True)
class Quote:
    ltp: int
    bid: int | None
    ask: int | None
    time: datetime


@dataclass
class Order:
    symbol: str
    side: str
    quantity: int  # units, not lots
    price: int  # limit price in paise, or MARKET
    source: str = 'screen'
    id: str = field(default_factory=lambda: uuid4().hex)
    created: str = field(default_factory=lambda: now_ist().isoformat())
    label: str = ''
    status: str = 'new'
    reason: str = ''
    accepted: str = ''
    fill_price: int | None = None
    last_price: int | None = None  # only for a market order: the last price before it was sent

    @property
    def signed_quantity(self):
        return self.quantity if self.side == BUY else -self.quantity


@dataclass
class Position:
    symbol: str
    label: str
    net: int = 0
    cash: int = 0  # money in minus money out, so P&L = cash + net * last price
    open_cost: Fraction = Fraction(0)

    def add(self, quantity, price):
        new = self.net + quantity
        self.cash -= quantity * price
        if self.net * quantity >= 0:  # opened or increased
            self.open_cost += quantity * price
        elif self.net * new >= 0:  # reduced or closed
            self.open_cost *= Fraction(new, self.net)
        else:  # flipped from long to short, or the reverse
            self.open_cost = Fraction(new * price)
        self.net = new

    @property
    def average(self):
        return round(self.open_cost / self.net) if self.net else None

    def pnl(self, last_price):
        return self.cash + self.net * last_price


@dataclass(frozen=True)
class Limits:
    allowed_names: tuple
    max_quantity_per_order: int
    max_order_value: int  # paise
    max_orders_per_minute: int
    max_orders_per_day: int
    max_daily_loss: int  # paise
    trading_start: time
    trading_end: time
    max_price_distance_percent: Decimal
    order_valid_seconds: int
    repeat_order_seconds: int

    @classmethod
    def load(cls, path):
        """Read limits.json. A missing, unknown or non-positive limit is an error, never a guess."""
        raw = json.loads(Path(path).read_text(encoding='utf-8'))
        raw = {key: value for key, value in raw.items() if not key.startswith('_')}
        readers = {
            'allowed_names': lambda v: tuple(str(name).upper() for name in v),
            'max_quantity_per_order': int,
            'max_order_value_rupees': to_paise,
            'max_orders_per_minute': int,
            'max_orders_per_day': int,
            'max_daily_loss_rupees': to_paise,
            'trading_start': time.fromisoformat,
            'trading_end': time.fromisoformat,
            'max_price_distance_percent': lambda v: Decimal(str(v)),
            'order_valid_seconds': int,
            'repeat_order_seconds': int,
        }
        wrong = sorted(set(readers) ^ set(raw))
        if wrong:
            raise ValueError(f'limits.json: missing or unknown setting: {", ".join(wrong)}')
        values = {}
        for key, reader in readers.items():
            try:
                value = reader(raw[key])
                too_small = not isinstance(value, (tuple, time)) and value <= 0
            except (TypeError, ValueError, InvalidOperation):
                raise ValueError(f'limits.json: {key} has an invalid value') from None
            if too_small:
                raise ValueError(f'limits.json: {key} must be more than zero')
            values[key.removesuffix('_rupees')] = value
        return cls(**values)


class PracticeSender:
    """A pretend exchange with fake money. Fills the whole order once the live price reaches it."""
    forgets_on_restart = True
    takes_market_orders = False

    def send(self, order):
        """Return (result, reason); result is 'placed', 'rejected' or 'unsure'."""
        return 'placed', ''

    def fill_price(self, order, quote):
        if order.side == BUY and quote.ask and quote.ask <= order.price:
            return quote.ask
        if order.side == SELL and quote.bid and quote.bid >= order.price:
            return quote.bid
        return None


class Engine:
    """`prices` needs contract(symbol) and quote(symbol); quote returns None unless it is live."""

    def __init__(self, limits, prices, sender, log_dir, clock=now_ist):
        self.limits, self.prices, self.sender, self.clock = limits, prices, sender, clock
        self.day = clock().date()
        self.orders = {}
        self.stop_reason = ''
        self._filled = []  # order IDs in the order they filled
        self._log_path = Path(log_dir) / f'orders-{self.day}.jsonl'
        self._log_path.parent.mkdir(parents=True, exist_ok=True)
        self._restore()

    # ---- What the screen and the backend script call ----

    def submit(self, order):
        """Check an order and queue it. Returns it with status 'waiting' or 'refused'."""
        if order.id in self.orders:
            # Not stored: it must never replace the original order with the same ID.
            order.status, order.reason = 'refused', 'An order with this ID already exists'
            self._write('duplicate', id=order.id)
            return order
        now = self.clock()
        contract = self.prices.contract(order.symbol)
        order.label = contract.label if contract else str(order.symbol)
        reason = self._refusal(order, contract, now)
        self.orders[order.id] = order
        if reason:
            self._update(order, 'refused', reason)
        else:
            order.accepted = now.isoformat()
            self._update(order, 'waiting')
        return order

    def cancel(self, order_id):
        order = self.orders[order_id]
        if order.status in ('waiting', 'placed'):
            self._update(order, 'cancelled', 'Cancelled by you')

    def resolve(self, order_id, status):
        """Record what the user found out about an unsure order. Does not resume trading."""
        order = self.orders[order_id]
        if order.status != 'unsure' or status not in ('placed', 'filled', 'rejected'):
            raise ValueError('Only an unsure order can be resolved, as placed, filled or rejected')
        if status == 'filled':
            # The worst price a limit order can get. For a market order it is only an estimate.
            order.fill_price = order.last_price if order.price == MARKET else order.price
            self._filled.append(order.id)
        self._update(order, status, 'Checked by you')

    def stop(self, reason):
        """Block all new orders. Orders already placed and open positions are left alone."""
        self.stop_reason = reason
        self._write('stop', reason=reason)
        self._cancel_waiting()

    def resume(self):
        if self.clock().date() == self.day:
            self.stop_reason = ''
            self._write('resume')

    def step(self):
        """Send at most one waiting order, then update the open ones. Call this regularly."""
        now = self.clock()
        if now.date() != self.day:
            if not self.stop_reason:
                self.stop('A new day has started. Close and reopen the app.')
            return
        if self.stop_reason:
            # Not every stop comes through stop(): after an internal error only the reason is set.
            self._cancel_waiting()
        else:
            self._send_next(now)
        self._update_open_orders(now)

    def has_waiting(self):
        return bool(self._with_status('waiting'))

    def positions(self):
        book = {}
        for order_id in self._filled:
            order = self.orders[order_id]
            position = book.setdefault(order.symbol, Position(order.symbol, order.label))
            position.add(order.signed_quantity, order.fill_price)
        return book

    def day_pnl(self):
        """Today's profit or loss in paise, or None if an open position has no live price."""
        total = 0
        for position in self.positions().values():
            quote = self.prices.quote(position.symbol) if position.net else None
            if position.net and quote is None:
                return None
            total += position.pnl(quote.ltp if quote else 0)
        return total

    def orders_today(self):
        return sum(1 for order in self.orders.values() if order.accepted)

    # ---- Safety checks: each returns the reason for refusing, or '' ----

    def _refusal(self, order, contract, now):
        limits = self.limits
        if self.stop_reason:
            return f'Trading is stopped: {self.stop_reason}'
        if now.date() != self.day:
            return 'A new day has started. Close and reopen the app.'
        if contract is None:
            return 'Unknown contract'
        if contract.name not in limits.allowed_names:
            return f'{contract.name} is not in the allowed list'
        if order.side not in (BUY, SELL):
            return 'Side must be BUY or SELL'
        if type(order.quantity) is not int or order.quantity <= 0:
            return 'Quantity must be a whole number above zero'
        if order.quantity % contract.lot_size:
            return f'Quantity must be a multiple of the lot size, {contract.lot_size}'
        if order.quantity > limits.max_quantity_per_order:
            return f'Quantity is above your limit of {limits.max_quantity_per_order}'
        market_order = order.price == MARKET and self.sender.takes_market_orders
        if type(order.price) is not int or (order.price <= 0 and not market_order):
            return 'Price must be above zero'
        if order.price % contract.tick_size:
            return f'Price must be a multiple of {rupees(contract.tick_size)}'
        return (self._value_refusal(order.quantity * order.price)
                or self._timing_refusal(order, now)
                or self._market_refusal(order, now)
                or self._frequency_refusal(order, now)
                or self._loss_refusal(order))

    def _value_refusal(self, value):
        if value > self.limits.max_order_value:
            return (f'Order value {rupees(value)} is above your limit of '
                    f'{rupees(self.limits.max_order_value)}')
        return ''

    def _timing_refusal(self, order, now):
        try:
            age = (now - datetime.fromisoformat(order.created)).total_seconds()
        except (TypeError, ValueError):
            return 'The order has no valid creation time'
        if age > self.limits.order_valid_seconds:
            return f'The order is too old ({age:.0f} seconds)'
        if age < -CLOCK_SKEW_SECONDS:
            return 'The order time is in the future. Check the PC clock.'
        return ''

    def _market_refusal(self, order, now):
        if not self._market_open(now):
            return 'The market is closed'
        quote = self.prices.quote(order.symbol)
        if quote is None:
            return 'No live price for this contract'
        if quote.time.astimezone(IST).date() != self.day:
            return 'The last price is not from today'
        if order.price == MARKET:  # It has no price to compare, so its value is all that can be checked.
            order.last_price = quote.ltp
            return self._value_refusal(order.quantity * quote.ltp)
        # Only the direction that can lose money at once: paying too much or selling too cheaply.
        too_far = Decimal(order.price - quote.ltp) / quote.ltp * 100
        if order.side == SELL:
            too_far = -too_far
        if too_far > self.limits.max_price_distance_percent:
            return (f'{order.side} price is {too_far:.1f}% {"above" if order.side == BUY else "below"} '
                    f'the market ({rupees(quote.ltp)}); '
                    f'your limit is {self.limits.max_price_distance_percent}%')
        return ''

    def _frequency_refusal(self, order, now):
        ages = [(now - datetime.fromisoformat(other.accepted)).total_seconds()
                for other in self.orders.values() if other.accepted]
        if sum(age < 60 for age in ages) >= self.limits.max_orders_per_minute:
            return f'Limit of {self.limits.max_orders_per_minute} orders per minute reached'
        if len(ages) >= self.limits.max_orders_per_day and not self._reduces_position(order):
            return (f'Limit of {self.limits.max_orders_per_day} orders per day reached. '
                    'Only orders that reduce a position are allowed.')
        for other in self.orders.values():
            same = ((other.symbol, other.side, other.quantity, other.price)
                    == (order.symbol, order.side, order.quantity, order.price))
            if same and other.accepted and (now - datetime.fromisoformat(
                    other.accepted)).total_seconds() < self.limits.repeat_order_seconds:
                return 'Same order sent twice in a row. Wait a moment if you really want another.'
        return ''

    def _loss_refusal(self, order):
        if self._reduces_position(order):
            return ''
        pnl = self.day_pnl()
        if pnl is None:
            return "Cannot work out today's loss: an open position has no live price"
        if pnl <= -self.limits.max_daily_loss:
            return (f'Daily loss limit of {rupees(self.limits.max_daily_loss)} reached. '
                    'Only orders that reduce a position are allowed.')
        return ''

    def _reduces_position(self, order):
        """True if this order, with those already on their way, only shrinks an open position."""
        position = self.positions().get(order.symbol)
        if position is None or position.net * order.signed_quantity >= 0:
            return False
        on_the_way = sum(other.quantity for other in self.orders.values()
                         if other.status in ACTIVE and other.symbol == order.symbol
                         and other.side == order.side and other.id != order.id)
        return on_the_way + order.quantity <= abs(position.net)

    def _market_open(self, now):
        return (now.weekday() < 5
                and self.limits.trading_start <= now.time() < self.limits.trading_end)

    # ---- Queue and open orders ----

    def _send_next(self, now):
        for order in self._with_status('waiting'):
            if self._timing_refusal(order, now):
                self._update(order, 'expired', 'Waited too long in the queue')
                continue
            reason = self._market_refusal(order, now)  # The market may have moved while it waited.
            if reason:
                self._update(order, 'refused', reason)
                continue
            # Logged before sending, so a crash in the middle is noticed at the next start.
            self._update(order, 'sending')
            try:
                result, reason = self.sender.send(order)
            except Exception as error:
                result, reason = 'unsure', f'Sending failed: {type(error).__name__}'
            if result in ('placed', 'rejected'):
                self._update(order, result, reason)
            else:
                self._update(order, 'unsure', reason or 'No clear answer')
                self.stop('Not sure whether an order went through. Check it before resuming.')
            return

    def _cancel_waiting(self):
        for order in self._with_status('waiting'):
            self._update(order, 'cancelled', 'Stopped before it was sent')

    def _update_open_orders(self, now):
        for order in self._with_status('placed'):
            if now.time() >= self.limits.trading_end:
                self._update(order, 'cancelled', 'The market closed')
                continue
            quote = self.prices.quote(order.symbol)
            price = self.sender.fill_price(order, quote) if quote else None
            if price is not None:
                order.fill_price = price
                self._filled.append(order.id)
                self._update(order, 'filled')

    def _with_status(self, status):
        return [order for order in self.orders.values() if order.status == status]

    # ---- Daily log: one line per change, and the source for restoring after a restart ----

    def _update(self, order, status, reason=''):
        order.status, order.reason = status, reason
        self._write('order', order=asdict(order))

    def _write(self, event, **data):
        line = json.dumps({'time': self.clock().isoformat(), 'event': event, **data})
        with self._log_path.open('a', encoding='utf-8') as log:
            log.write(line + '\n')
            log.flush()
            os.fsync(log.fileno())

    def _restore(self):
        if not self._log_path.exists():
            return
        text = self._log_path.read_text(encoding='utf-8')
        lines = text.splitlines()
        if text and not text.endswith('\n'):
            # The app died in the middle of writing the last line. Drop only that line.
            lines.pop()
            self._log_path.write_text(''.join(line + '\n' for line in lines), encoding='utf-8')
        for line in lines:
            entry = json.loads(line)
            if entry['event'] == 'order':
                order = Order(**entry['order'])
                if order.status == 'filled':
                    self._filled.append(order.id)
                self.orders[order.id] = order
            elif entry['event'] == 'stop':
                self.stop_reason = entry['reason']
            elif entry['event'] == 'resume':
                self.stop_reason = ''
        for order in list(self.orders.values()):
            if order.status == 'waiting':
                self._update(order, 'expired', 'The app closed before it was sent')
            elif order.status == 'placed' and self.sender.forgets_on_restart:
                self._update(order, 'cancelled', 'The practice exchange restarted')
            elif order.status == 'sending':
                self._update(order, 'unsure', 'The app closed while it was being sent')
                self.stop('Not sure whether an order went through. Check it before resuming.')
