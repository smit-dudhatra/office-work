"""Offline checks for the order engine. Run:  python -m unittest test_core -v"""
import json
import tempfile
import unittest
from datetime import datetime, time, timedelta
from decimal import Decimal
from pathlib import Path

from core import (BUY, IST, SELL, Contract, Engine, Limits, Order, Position, PracticeSender, Quote,
                  to_paise)

START = datetime(2026, 12, 30, 11, 0, tzinfo=IST)  # a Wednesday
CE, PE, STOCK = 'NIFTYCE', 'NIFTYPE', 'OTHER'


class FakePrices:
    def __init__(self):
        self.contracts = {
            CE: Contract(CE, 'NIFTY CE', 'NIFTY', 'NFO', '1', 65, 5),
            PE: Contract(PE, 'NIFTY PE', 'NIFTY', 'NFO', '2', 65, 5),
            STOCK: Contract(STOCK, 'OTHER', 'OTHER', 'NSE', '3', 1, 5),
        }
        self.quotes = {symbol: Quote(10000, 9990, 10010, START) for symbol in self.contracts}

    def contract(self, symbol):
        return self.contracts.get(symbol)

    def quote(self, symbol):
        return self.quotes.get(symbol)

    def move(self, symbol, ltp):
        self.quotes[symbol] = Quote(ltp, ltp - 10, ltp + 10, START)


class BrokenSender(PracticeSender):
    def __init__(self, answer):
        self.answer, self.calls = answer, 0

    def send(self, order):
        self.calls += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


class EngineTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.now = START
        self.prices = FakePrices()
        self.settings = dict(
            allowed_names=('NIFTY',), max_quantity_per_order=130, max_order_value=2_000_000,
            max_orders_per_minute=5, max_orders_per_day=8, max_daily_loss=200_000,
            trading_start=time(9, 15), trading_end=time(15, 30),
            max_price_distance_percent=Decimal(5), order_valid_seconds=20, repeat_order_seconds=3)
        self.engine = self.make()

    def make(self, sender=None, **changes):
        return Engine(Limits(**{**self.settings, **changes}), self.prices,
                      sender or PracticeSender(), self.folder, clock=lambda: self.now)

    def order(self, side=BUY, quantity=65, price=10010, symbol=CE, **extra):
        extra.setdefault('created', self.now.isoformat())
        return Order(symbol, side, quantity, price, **extra)

    def send(self, *args, **kwargs):
        """Submit one order, let the engine run once, and move time past the repeat check."""
        order = self.engine.submit(self.order(*args, **kwargs))
        self.engine.step()
        self.now += timedelta(seconds=15)
        return order

    def assertRefused(self, order, words):
        self.assertEqual(order.status, 'refused', order)
        self.assertIn(words, order.reason)

    # ---- Normal orders ----

    def test_buy_fills_at_the_ask_not_at_the_limit_price(self):
        order = self.send(price=10050)
        self.assertEqual((order.status, order.fill_price), ('filled', 10010))

    def test_order_waits_until_the_price_reaches_it_and_can_be_cancelled(self):
        first, second = self.send(price=9900), self.send(price=9800)
        self.assertEqual((first.status, second.status), ('placed', 'placed'))
        self.prices.move(CE, 9890)
        self.engine.step()
        self.assertEqual((first.status, first.fill_price), ('filled', 9900))
        self.engine.cancel(second.id)
        self.engine.cancel(first.id)  # A filled order cannot be cancelled.
        self.assertEqual((first.status, second.status), ('filled', 'cancelled'))

    def test_only_one_order_is_sent_per_step(self):
        orders = [self.engine.submit(self.order(price=9900 + 5 * n)) for n in range(3)]
        self.engine.step()
        self.assertEqual([order.status for order in orders], ['placed', 'waiting', 'waiting'])

    # ---- Safety limits ----

    def test_basic_limits(self):
        cases = [
            (dict(symbol='NOPE'), 'Unknown contract'),
            (dict(symbol=STOCK, quantity=1), 'not in the allowed list'),
            (dict(side='HOLD'), 'BUY or SELL'),
            (dict(quantity=0), 'whole number'),
            (dict(quantity=-65), 'whole number'),
            (dict(quantity=65.0), 'whole number'),
            (dict(quantity=64), 'lot size'),
            (dict(quantity=195), 'above your limit of 130'),
            (dict(price=0), 'above zero'),
            (dict(price=10011), 'multiple of 0.05'),
            (dict(price=10505), 'above the market'),
            (dict(side=SELL, price=9495), 'below the market'),
            (dict(created=(START - timedelta(seconds=21)).isoformat()), 'too old'),
            (dict(created=(START + timedelta(seconds=60)).isoformat()), 'in the future'),
            (dict(created='yesterday'), 'valid creation time'),
            (dict(created='2026-12-30T11:00:00'), 'valid creation time'),
        ]
        for changes, words in cases:
            with self.subTest(changes):
                self.assertRefused(self.engine.submit(self.order(**changes)), words)
        self.assertEqual(self.engine.orders_today(), 0)

    def test_market_order_is_limited_by_its_value_at_the_last_price(self):
        class Sender(BrokenSender):
            takes_market_orders = True

        self.engine = self.make(Sender(('unsure', '')))
        self.assertRefused(self.send(price=-5), 'above zero')
        self.prices.move(CE, 40000)  # 65 x 400 = 26,000
        self.assertRefused(self.send(price=0), 'Order value 26,000.00')
        self.prices.move(CE, 20000)
        waiting = self.engine.submit(self.order(price=0))
        self.prices.move(CE, 40000)  # The price doubles just before it is sent.
        self.engine.step()
        self.assertRefused(waiting, 'Order value')
        self.now += timedelta(seconds=15)
        self.prices.move(CE, 20000)
        order = self.send(price=0)
        self.assertEqual((order.status, self.engine.sender.calls), ('unsure', 1))
        self.engine = self.make(Sender(('unsure', '')))  # 'checked filled' is a new start of the program.
        self.engine.resolve(order.id, 'filled')
        self.assertEqual(self.engine.orders[order.id].fill_price, 20000)  # not 0, which would be a big profit
        self.prices.move(CE, 19000)
        self.assertEqual(self.engine.day_pnl(), -65 * 1000)

    def test_prices_that_can_only_wait_are_allowed(self):
        self.assertEqual(self.send(BUY, price=100).status, 'placed')
        self.assertEqual(self.send(SELL, price=20000).status, 'placed')

    def test_unsure_order_can_be_resolved_once(self):
        self.engine = self.make(BrokenSender(('unsure', '')))
        order = self.send()
        self.engine.resolve(order.id, 'filled')
        self.assertEqual(self.engine.positions()[CE].net, 65)
        with self.assertRaises(ValueError):
            self.engine.resolve(order.id, 'rejected')
        self.assertTrue(self.engine.stop_reason)
        self.assertEqual(self.make().positions()[CE].net, 65)

    def test_order_value_limit(self):
        self.engine = self.make(max_order_value=650_000)
        self.assertRefused(self.engine.submit(self.order(price=10005)), 'Order value')
        self.assertEqual(self.engine.submit(self.order(price=10000)).status, 'waiting')

    def test_market_hours(self):
        for moment in (START.replace(hour=9, minute=14), START.replace(hour=15, minute=30),
                       START + timedelta(days=3)):  # a Saturday
            with self.subTest(moment):
                self.now = moment
                self.engine = self.make()
                self.assertRefused(self.engine.submit(self.order()), 'market is closed')

    def test_no_live_price_or_an_old_price_blocks_orders(self):
        self.prices.quotes[CE] = Quote(10000, 9990, 10010, START - timedelta(days=1))
        self.assertRefused(self.engine.submit(self.order()), 'not from today')
        del self.prices.quotes[CE]
        self.assertRefused(self.engine.submit(self.order()), 'No live price')

    def test_same_id_is_never_placed_twice_and_keeps_the_original(self):
        original = self.send(id='abc')
        self.assertRefused(self.engine.submit(self.order(SELL, id='abc')), 'already exists')
        self.assertIs(self.engine.orders['abc'], original)
        self.assertEqual(self.make().orders['abc'].side, BUY)

    def test_double_press_is_refused(self):
        self.engine.submit(self.order())
        self.assertRefused(self.engine.submit(self.order()), 'sent twice')
        self.now += timedelta(seconds=3)
        self.assertEqual(self.engine.submit(self.order()).status, 'waiting')

    def test_orders_per_minute(self):
        for n in range(5):
            self.engine.submit(self.order(price=9900 + 5 * n))
        self.assertRefused(self.engine.submit(self.order()), 'per minute')
        self.now += timedelta(seconds=60)
        self.assertEqual(self.engine.submit(self.order()).status, 'waiting')

    def test_daily_order_limit_still_lets_you_close_a_position(self):
        self.engine = self.make(max_orders_per_day=2)
        self.send(), self.send()  # long 130
        self.assertRefused(self.send(), 'per day')
        self.assertEqual(self.send(SELL, 130, 9990).status, 'filled')
        self.assertRefused(self.send(SELL, price=9990), 'per day')  # This would open a short.

    def test_daily_loss_limit_still_lets_you_close_but_not_flip(self):
        self.send(quantity=130)
        self.prices.move(CE, 8000)  # loss: 130 * 20.10 = 2,613 rupees
        self.assertRefused(self.send(symbol=PE), 'Daily loss limit')
        self.assertEqual(self.send(SELL, 65, 8200).status, 'placed')
        # 65 are already on their way out, so 130 more would flip the position.
        self.assertRefused(self.send(SELL, 130, 7990), 'Daily loss limit')
        self.assertEqual(self.send(SELL, 65, 7990).status, 'filled')

    def test_unknown_loss_blocks_new_positions(self):
        self.send()
        del self.prices.quotes[CE]
        self.assertIsNone(self.engine.day_pnl())
        self.assertRefused(self.send(symbol=PE), "Cannot work out today's loss")

    # ---- Queue, stopping and doubt ----

    def test_order_that_waited_too_long_is_not_sent(self):
        order = self.engine.submit(self.order())
        self.now += timedelta(seconds=21)
        self.engine.step()
        self.assertEqual(order.status, 'expired')

    def test_price_that_moved_away_while_waiting_blocks_the_order(self):
        order = self.engine.submit(self.order())
        self.prices.move(CE, 9000)
        self.engine.step()
        self.assertRefused(order, 'above the market')

    def test_stop_cancels_the_queue_and_blocks_new_orders(self):
        resting, waiting = self.send(price=9900), self.engine.submit(self.order())
        self.engine.stop('Stopped by you')
        self.engine.step()
        self.assertEqual((resting.status, waiting.status), ('placed', 'cancelled'))
        self.assertRefused(self.engine.submit(self.order(price=9950)), 'stopped')
        self.engine.resume()
        self.assertEqual(self.engine.submit(self.order(price=9950)).status, 'waiting')

    def test_nothing_is_sent_while_stopped_by_an_internal_error(self):
        sender = BrokenSender(('placed', ''))
        self.engine = self.make(sender)
        order = self.engine.submit(self.order(price=9900))
        self.engine.stop_reason = 'Internal error'  # app.py sets this itself when step() fails.
        self.engine.step()
        self.assertEqual((order.status, sender.calls), ('cancelled', 0))
        self.engine.resume()
        self.engine.step()
        self.assertEqual((order.status, sender.calls), ('cancelled', 0))

    def test_an_unclear_result_stops_everything_and_is_never_retried(self):
        for answer in (('unsure', ''), ('strange', ''), OSError('lost')):
            with self.subTest(answer):
                sender = BrokenSender(answer)
                self.engine = self.make(sender)
                self.engine.resume()
                first, second = (self.engine.submit(self.order(price=p)) for p in (9900, 9905))
                for _ in range(3):
                    self.engine.step()
                self.assertEqual((first.status, second.status), ('unsure', 'cancelled'))
                self.assertEqual(sender.calls, 1)
                self.assertTrue(self.engine.stop_reason)
                self.now += timedelta(minutes=2)

    def test_open_orders_are_cancelled_when_the_market_closes(self):
        order = self.send(price=9900)
        self.now = START.replace(hour=15, minute=30)
        self.prices.move(CE, 9800)
        self.engine.step()
        self.assertEqual(order.status, 'cancelled')

    def test_a_new_day_needs_a_restart(self):
        self.now += timedelta(days=1)
        self.engine.step()
        self.engine.resume()
        self.assertRefused(self.engine.submit(self.order()), 'new day')

    # ---- Restarting ----

    def test_restart_keeps_positions_counts_and_the_stop(self):
        self.send(), self.send(price=9900)
        self.engine.stop('Stopped by you')
        again = self.make()
        self.assertEqual(again.positions()[CE].net, 65)
        self.assertEqual(again.orders_today(), 2)
        self.assertEqual([o.status for o in again.orders.values()], ['filled', 'cancelled'])
        self.assertEqual(again.stop_reason, 'Stopped by you')
        self.assertEqual(self.make().positions()[CE].net, 65)

    def test_crash_while_sending_is_noticed(self):
        order = self.engine.submit(self.order())
        self.engine._update(order, 'sending')
        again = self.make()
        self.assertEqual(again.orders[order.id].status, 'unsure')
        self.assertTrue(again.stop_reason)

    def test_half_written_last_line_is_dropped(self):
        self.send()
        log = next(Path(self.folder).glob('*.jsonl'))
        with log.open('a', encoding='utf-8') as output:
            output.write('{"time": "2026')
        self.assertEqual(self.make().positions()[CE].net, 65)
        self.send(symbol=PE)
        self.assertEqual(len(self.make().positions()), 2)


class MoneyTest(unittest.TestCase):
    def test_position_maths(self):
        position = Position(CE, 'NIFTY CE')
        position.add(65, 10000)
        position.add(65, 11000)
        self.assertEqual((position.net, position.average), (130, 10500))
        position.add(-65, 12000)
        self.assertEqual((position.average, position.pnl(12000)), (10500, 2 * 65 * 1500))
        position.add(-130, 12000)  # flips to short 65
        self.assertEqual((position.net, position.average), (-65, 12000))
        self.assertEqual(position.pnl(11000), 2 * 65 * 1500 + 65 * 1000)
        position.add(65, 11000)
        self.assertEqual((position.net, position.average), (0, None))

    def test_rupees_to_paise(self):
        self.assertEqual([to_paise(v) for v in ('100.05', '1,250', 0.1, 25000)],
                         [10005, 125000, 10, 2500000])
        for bad in ('', 'abc', '1.005', 'nan', 'inf'):
            with self.subTest(bad), self.assertRaises(ValueError):
                to_paise(bad)

    def test_limits_file(self):
        source = Path(__file__).with_name('limits.json')
        self.assertEqual(Limits.load(source).trading_start, time(9, 15))
        good = json.loads(source.read_text(encoding='utf-8'))
        for change in ({'max_orders_per_day': 0}, {'max_daily_loss_rupees': 'lots'}, {'typo': 1},
                       {'max_price_distance_percent': 'NaN'}):
            with self.subTest(change), tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / 'limits.json'
                path.write_text(json.dumps({**good, **change}), encoding='utf-8')
                with self.assertRaises(ValueError):
                    Limits.load(path)


if __name__ == '__main__':
    unittest.main()
