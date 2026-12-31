"""Checks real_order.py against a fake form on an invisible desktop. Never touches the real ODIN.

Run:  python -m unittest test_real_order -v
"""
import ctypes
import tempfile
import threading
import unittest
from ctypes import wintypes

import test_core
import test_odin_form as fakes
from core import BUY, SELL, Contract, Engine, Limits, Order, Quote
from odin_form import SETTINGS, user32
from real_order import SUBMIT_ID, WM_COMMAND, OdinSender

CE = 'NIFTY05JAN2726400CE'
LABEL = 'NIFTY 05 JAN 2027 26400 CE'
user32.PeekMessageW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]


QUESTION = ('Price specified is lesser than 1.50, Price is not in range of LTP Based Price Band.\n'
            'Do you want to Submit?')


class LiveFake:
    """A fake ODIN on its own thread that reacts to clicks and opens the given messages in turn."""

    def __init__(self, *messages, **fields):
        self.messages, self.fields = list(messages), fields
        self.submits, self.answers, self.popup, self.odin = 0, [], None, None
        self.ready, self.done = threading.Event(), threading.Event()

    def __enter__(self):
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        assert self.ready.wait(10)
        return self

    def __exit__(self, *_):
        self.done.set()
        self.thread.join(10)

    def _run(self):
        fakes.enter_hidden_desktop()
        self.odin = fakes.FakeOdin(**self.fields)
        self.ready.set()
        message = wintypes.MSG()
        while not self.done.wait(0.002):
            while user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                if message.message == WM_COMMAND and message.wParam == SUBMIT_ID:
                    self.submits += 1
                    self._next_message()
                elif message.message == WM_COMMAND and message.wParam in (6, 7):  # Yes, No
                    self.answers.append(message.wParam)
                    user32.DestroyWindow(self.popup)
                    self.popup = None
                    user32.EnableWindow(self.odin.main, True)
                    self._next_message()
                else:
                    user32.DispatchMessageW(ctypes.byref(message))
        if self.popup:
            user32.DestroyWindow(self.popup)
        self.odin.close()

    def _next_message(self):
        if self.messages:
            user32.EnableWindow(self.odin.main, False)
            window, visible = self.odin._window, fakes.WS_VISIBLE | fakes.WS_CHILD
            self.popup = window('#32770', 'Odin95', fakes.WS_VISIBLE, None, 0)
            window('STATIC', self.messages.pop(0), visible, self.popup, 65535)
            window('BUTTON', '&Yes', visible, self.popup, 6)
            window('BUTTON', '&No', visible, self.popup, 7)


class RealOrderTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder, self.now = folder.name, test_core.START
        self.prices = test_core.FakePrices()
        self.prices.contracts[CE] = Contract(CE, LABEL, 'NIFTY', 'NFO', '9', 65, 5)
        self.prices.quotes[CE] = Quote(270, 265, 275, self.now)
        self.engine = self.make()

    def make(self):
        sender = OdinSender(self.prices, 'TEST1', fakes.THIS_PROCESS, watch_seconds=0.6)
        limits = Limits.load(SETTINGS.parent.parent / 'limits.json')
        return Engine(limits, self.prices, sender, self.folder, clock=lambda: self.now)

    def send(self, side=BUY, quantity=65, price=100):
        order = self.engine.submit(Order(CE, side, quantity, price, created=self.now.isoformat()))
        for _ in range(3):
            self.engine.step()
        return order

    def check(self, fake, order, status, submits, answers=()):
        self.assertEqual((order.status, fake.submits, fake.answers), (status, submits, list(answers)),
                         order.reason)

    @fakes.on_hidden_desktop
    def test_no_message_submits_once_and_allows_the_next_order(self):
        with LiveFake() as fake:
            self.check(fake, self.send(), 'placed', 1)
            self.engine = self.make()  # The next command starts the program again.
            self.check(fake, self.send(price=105), 'placed', 2)
            self.assertEqual(self.engine.orders_today(), 2)

    @fakes.on_hidden_desktop
    def test_price_question_is_answered_yes_once(self):
        with LiveFake(QUESTION) as fake:
            order = self.send()
            self.check(fake, order, 'placed', 1, [6])
            self.assertIn('Yes was clicked', order.reason)

    @fakes.on_hidden_desktop
    def test_second_or_unknown_message_is_never_answered_and_locks(self):
        for messages, answers in (((QUESTION, 'Order will be sent. OK?'), [6]), ((QUESTION, QUESTION), [6]),
                                  (('Margin is short. Do you want to Submit?',), []),
                                  ((QUESTION.replace('lesser', 'greater'),), []),
                                  ((QUESTION + ' Quantity is also unusual.',), [])):
            with self.subTest(messages), LiveFake(*messages) as fake:
                order = self.send(price=100 + 5 * len(self.engine.orders))
                self.check(fake, order, 'unsure', 1, answers)
                self.assertIn('NOT answered', order.reason)
                for engine in (self.engine, self.make()):
                    self.engine = engine
                    self.check(fake, self.send(price=50), 'refused', 1, answers)
                self.engine.resolve(order.id, 'rejected')
                self.engine.resume()
                # Allowed again, but the message is still open in ODIN, so nothing is submitted.
                late = self.send(price=55 + 5 * len(self.engine.orders))
                self.check(fake, late, 'rejected', 1, answers)
                self.assertIn('Answer it first', late.reason)
                self.now += test_core.timedelta(minutes=2)

    @fakes.on_hidden_desktop
    def test_never_submits_when_anything_is_wrong(self):
        for name, value in (('strike', '26450.00'), ('client', 'OTHER'), ('side', 'SELL')):
            with self.subTest(name), LiveFake(**{name: value}) as fake:
                order = self.send(price=100 + 5 * len(self.engine.orders))
                self.check(fake, order, 'rejected', 0)
                self.assertIn('NOT SENT', order.reason)
        with LiveFake() as fake:
            user32.SendMessageW(fake.odin.controls['price'], 0x00CF, 1, None)  # ignores typing
            self.check(fake, self.send(price=150), 'rejected', 0)
            user32.SendMessageW(fake.odin.controls['price'], 0x00CF, 0, None)
            user32.EnableWindow(fake.odin.submit, False)
            self.check(fake, self.send(price=155), 'rejected', 0)

    @fakes.on_hidden_desktop
    def test_safety_limits_apply_before_the_form_is_touched(self):
        with LiveFake() as fake:
            for side, quantity, price in ((BUY, 130, 100), (BUY, 65, 300), (SELL, 65, 240), (BUY, 64, 100)):
                self.check(fake, self.send(side, quantity, price), 'refused', 0)
            self.now = self.now.replace(hour=15, minute=31)
            self.check(fake, self.send(), 'refused', 0)
            self.assertEqual(self.price_box(fake), '2.65')

    def price_box(self, fake):
        return fakes.odin_form.text_of(fake.odin.controls['price'])

    @fakes.on_hidden_desktop
    def test_no_open_form_means_not_sent(self):
        order = self.send()
        self.assertEqual(order.status, 'rejected')
        self.assertFalse(self.engine.stop_reason)


if __name__ == '__main__':
    unittest.main()
