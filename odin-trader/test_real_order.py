"""Checks real_order.py against a fake ODIN on an invisible desktop. Never touches the real ODIN.

Run:  python -m unittest test_real_order -v
"""
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from ctypes import wintypes
from pathlib import Path
from unittest import mock

import core
import odin_watch
import real_order
import test_core
import test_odin_form as fakes
import test_odin_watch
from core import BUY, SELL, Contract, Engine, Limits, Order, Quote
from odin_form import SETTINGS, OrderForm, user32
from real_order import PASSWORD_ID, SUBMIT_ID, TEST_PASSED, WM_COMMAND, OdinSender
from test_odin_watch import FakeTerminal, set_dialog_proc

CE = 'NIFTY05JAN2726400CE'
LABEL = 'NIFTY 05 JAN 2027 26400 CE'
NEXT = Contract('NIFTY05JAN2726450CE', 'NIFTY 05 JAN 2027 26450 CE', 'NIFTY', 'NFO', '10', 65, 5)
user32.IsDialogMessageW.argtypes = [wintypes.HWND, ctypes.c_void_p]
# Made up. The real ones are only in data/odin.json.
WRONG, RIGHT = 'Wrong@1', 'Right@2'


QUESTION = ('Price specified is lesser than 1.50, Price is not in range of LTP Based Price Band.\n'
            'Do you want to Submit?')


class LiveFake:
    """A fake ODIN on its own thread that reacts to clicks and opens the given messages in turn."""

    def __init__(self, *messages, lock=None, on_wrong='clear', lock_text='Enter password to resume trading ...',
                 lock_style=0x20, lock_after_submit=False, desktop_owner=None, **fields):
        self.messages, self.fields = list(messages), fields
        self.lock, self.on_wrong, self.lock_text, self.lock_style = lock, on_wrong, lock_text, lock_style
        self.lock_after_submit, self.desktop_owner = lock_after_submit, desktop_owner
        self.lock_window, self.box, self.attempts = None, None, []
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
        fakes.enter_hidden_desktop(self.desktop_owner)
        self.odin = FakeTerminal(**self.fields)
        if self.lock:
            self._show_lock()
        self.ready.set()
        message = wintypes.MSG()
        while fakes.running(self.done):
            while user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                if self.lock_window and user32.IsDialogMessageW(self.lock_window, ctypes.byref(message)):
                    continue
                if message.message == 0x0100 and self.odin.key(message.hWnd, message.wParam):
                    continue
                if message.message == WM_COMMAND and message.wParam == SUBMIT_ID:
                    self.submits += 1
                    self._next_message()
                    if self.lock_after_submit:
                        self._show_lock()
                elif message.message == WM_COMMAND and message.wParam in (6, 7):  # Yes, No
                    self.answers.append(message.wParam)
                    user32.DestroyWindow(self.popup)
                    self.popup = None
                    user32.EnableWindow(self.odin.main, True)
                    self._next_message()
                else:
                    user32.DispatchMessageW(ctypes.byref(message))
        for window in filter(None, (self.popup, self.lock_window)):
            user32.DestroyWindow(window)
        self.odin.close()

    def _show_lock(self):
        """Like ODIN's lock screen: no button, so only Enter in the password box does something."""
        user32.EnableWindow(self.odin.main, False)
        window, visible = self.odin._window, fakes.WS_VISIBLE | fakes.WS_CHILD
        self.lock_window = window('#32770', '', fakes.WS_VISIBLE, None, 0)
        self.box = window('EDIT', '', visible | self.lock_style, self.lock_window, PASSWORD_ID)
        window('STATIC', 'Password :', visible, self.lock_window, 65535)
        window('STATIC', self.lock_text, visible, self.lock_window, 18571)
        self._proc = set_dialog_proc(self.lock_window, self._on_lock)

    def _on_lock(self, window, message, wparam, _):
        if message != WM_COMMAND or wparam != 1:  # 1: Enter was pressed in the dialog
            return 0
        self.attempts.append(fakes.odin_form.text_of(self.box))
        if self.attempts[-1] == self.lock or self.on_wrong == 'new screen':
            user32.EnableWindow(self.odin.main, True)
            self.lock_window = None
            user32.DestroyWindow(window)
            if self.attempts[-1] != self.lock:
                self._show_lock()
        elif self.on_wrong == 'clear':
            user32.SendMessageW(self.box, 0x000C, 0, ctypes.c_wchar_p(''))
        elif self.on_wrong == 'message':
            self._next_message()
        return 1

    def _next_message(self):
        if self.messages:
            user32.EnableWindow(self.odin.main, False)
            window, visible = self.odin._window, fakes.WS_VISIBLE | fakes.WS_CHILD
            self.popup = window('#32770', 'Odin95', fakes.WS_VISIBLE, None, 0)
            window('STATIC', self.messages.pop(0), visible, self.popup, 65535)
            window('BUTTON', '&Yes', visible, self.popup, 6)
            window('BUTTON', '&No', visible, self.popup, 7)


class SeparateFake:
    """A LiveFake in a program of its own, like the real ODIN. Windows then hides the password box."""

    def __init__(self, **options):
        self.options = json.dumps({**options, 'desktop_owner': os.getpid()})

    def __enter__(self):
        self.program = subprocess.Popen([sys.executable, __file__, '--fake', self.options], text=True,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        assert self.program.stdout.readline() == 'ready\n'
        return self

    def __exit__(self, *_):
        output, _ = self.program.communicate('stop\n', timeout=20)
        self.attempts, self.submits = json.loads(output)

    @staticmethod
    def run(options):
        with LiveFake(**json.loads(options)) as fake:
            print('ready', flush=True)
            sys.stdin.readline()
            print(json.dumps([fake.attempts, fake.submits]))


class RealOrderTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder, self.now = folder.name, test_core.START
        self.prices = test_core.FakePrices()
        self.prices.contracts[CE] = Contract(CE, LABEL, 'NIFTY', 'NFO', '9', 65, 5)
        self.prices.quotes[CE] = Quote(270, 265, 275, self.now)
        self.settings = Path(folder.name) / 'odin.json'
        self.save([WRONG, RIGHT])
        for module, name, seconds in ((real_order, 'UNLOCK_SECONDS', 1.5), (real_order, 'USABLE_SECONDS', 0.2),
                                      (odin_watch, 'OPEN_SECONDS', 2), (odin_watch, 'CONTRACT_SECONDS', 2)):
            patcher = mock.patch.object(module, name, seconds)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.engine = self.make()

    def make(self, submit=True):
        self.said = []
        sender = OdinSender(self.prices, 'TEST1', fakes.THIS_PROCESS, watch_seconds=0.6,
                            settings=self.settings, submit=submit, say=self.said.append)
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
            self.assertIsNone(fake.odin.form)  # Closed after the order, so nothing old is reused.
            self.check(fake, self.send(price=105), 'placed', 2)
            self.assertEqual(self.engine.orders_today(), 2)

    @fakes.on_hidden_desktop
    def test_a_form_that_does_not_close_does_not_change_the_result(self):
        with LiveFake(ignore=[0x1B]) as fake:
            order = self.send()
            self.check(fake, order, 'placed', 1)
            self.assertIn('close it with Esc', order.reason)

    def trader(self, testing=False):
        """The whole program, with the contract, clock and process of the fake."""
        self.printed = []
        patches = [mock.patch.object(module, 'now_ist', lambda: self.now) for module in (core, real_order, odin_watch)]
        patches += [mock.patch.object(real_order, name, value) for name, value in (
            ('PROCESS', fakes.THIS_PROCESS), ('SETTINGS', self.settings),
            ('todays_options', lambda: {LABEL: self.prices.contracts[CE], NEXT.label: NEXT}))]
        patches.append(mock.patch('builtins.print', lambda text, **_: self.printed.append(text)))
        for patcher in patches:
            patcher.start()
            self.addCleanup(patcher.stop)
        trader = real_order.Trader(Path(self.folder), testing)
        trader.sender.watch_seconds = 0.6
        return trader

    @fakes.on_hidden_desktop
    def test_orders_one_after_another_with_the_price_from_odin(self):
        contract, trader = ('BUY', 'NIFTY', '05JAN2027', '26400', 'CE'), self.trader()
        again = [(0x1B, 'form'), (0x70, 'picture')]  # Close the used form, and open a new one.
        with LiveFake(clock=lambda: self.now) as fake:
            self.assertEqual(trader.prepare(*contract), 0)
            self.assertEqual(fake.submits, 0)
            keys = list(fake.odin.keys)
            self.assertEqual(trader.order(*contract, '65', '3.00'), 1)  # 2.70 + 11%
            self.assertIn('above the market', self.printed[-1])
            for bad in (('x', '2.50'), ('65', '2.555'), ('65', 'x')):
                with self.assertRaises(ValueError):
                    trader.order(*contract, *bad)
            self.assertEqual((fake.submits, fake.odin.keys), (0, keys))
            for number, price in enumerate(('2.50', '2.55'), 1):
                self.now += test_core.timedelta(seconds=10)
                fake.odin._load()
                self.assertEqual(trader.order(*contract, '65', price), 0, self.printed)
                self.assertEqual((fake.submits, fake.odin.keys), (number, keys + again * number))
                self.assertEqual(OrderForm(fakes.THIS_PROCESS).read()['price'], '2.65')  # a new form
            self.assertFalse([line for line in self.printed if 'TEST1' in line or WRONG in line])

    @fakes.on_hidden_desktop
    def test_another_strike_is_changed_in_the_open_form(self):
        self.another_strike(proof=True)

    @fakes.on_hidden_desktop
    def test_another_strike_gets_a_new_form_without_proof(self):
        self.another_strike(proof=False)

    def another_strike(self, proof):
        reopen, first = [(0x1B, 'form'), (0x70, 'picture')], ('BUY', 'NIFTY', '05JAN2027', '26400', 'CE', '65', '2.50')
        for testing in (True, False):
            with self.subTest(testing=testing), LiveFake(clock=lambda: self.now) as fake:
                trader = self.trader(testing)
                self.now += test_core.timedelta(minutes=2)
                self.assertEqual(trader.order(*first), 0, self.printed)
                self.assertNotIn('changed in the open form', '\n'.join(self.printed))
                keys = list(fake.odin.keys)
                self.now += test_core.timedelta(seconds=10)
                fake.odin._load()
                if not proof:
                    fake.odin.refill = lambda *_: None
                self.assertEqual(trader.order('BUY', 'NIFTY', '05JAN2027', '26450', 'CE', '65', '1.50'), 0, self.printed)
                # A real order closes the form and prepares a new one, however it was opened.
                self.assertEqual(fake.odin.keys[len(keys):], reopen * ((not proof) + (not testing)))
                self.assertEqual(fake.submits, 0 if testing else 2)
                report = '\n'.join(self.printed)
                self.assertEqual('ODIN filled in 1012.15, last price 1,002.10' in report, proof)
                self.assertEqual('NOT proven' in report, not proof)
                self.assertEqual('for:\n  BUY 65 NIFTY 05JAN2027 26450 CE at 1.50' in report, proof and not testing)

    @fakes.on_hidden_desktop
    def test_a_form_changed_just_before_typing_is_noticed(self):
        contract, trader = ('BUY', 'NIFTY', '05JAN2027', '26400', 'CE'), self.trader()
        real_fill = real_order.fill
        for field, value in (('strike', '26450.00'), ('side', 'SELL'), ('client', 'OTHER')):
            def change_then_fill(form, expected):
                fake.odin.form.set(field, value)
                real_fill(form, expected)

            with (self.subTest(field), LiveFake(clock=lambda: self.now) as fake,
                  mock.patch.object(real_order, 'fill', change_then_fill)):
                self.now += test_core.timedelta(seconds=30)
                self.assertEqual(trader.order(*contract, '65', '2.50'), 1)
                self.assertIn('Nothing was changed', self.printed[-1])
                self.assertEqual(fake.submits, 0)

    @fakes.on_hidden_desktop
    def test_after_an_unsure_order_nothing_is_sent_until_it_is_checked(self):
        contract, trader = ('BUY', 'NIFTY', '05JAN2027', '26400', 'CE'), self.trader()
        with LiveFake('Something new', clock=lambda: self.now) as fake:
            self.assertEqual(trader.order(*contract, '65', '2.50'), 1)
            self.assertIn('LOCKED', self.printed[-1])
            with self.assertRaisesRegex(real_order.FormError, 'checked placed'):
                trader.order(*contract, '65', '2.55')
            self.assertEqual(real_order.record_check(trader.engine, 'rejected'), 0)
            with self.assertRaises(real_order.FormError):  # The message is still open in ODIN.
                trader.order(*contract, '65', '2.60')
            self.assertEqual((fake.submits, fake.answers), (1, []))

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
        def ignore_typing(form):
            user32.SendMessageW(form.controls['price'], 0x00CF, 1, None)

        def disable_submit(form):
            user32.EnableWindow(form.submit, False)

        for name, value in (('strike', '26450.00'), ('client', 'OTHER'), ('side', 'SELL'), ('number', '8'),
                            ('after_open', ignore_typing), ('after_open', disable_submit)):
            with self.subTest(name), LiveFake(**{name: value}) as fake:
                order = self.send(price=100 + 5 * len(self.engine.orders))
                self.check(fake, order, 'rejected', 0)
                self.assertIn('NOT SENT', order.reason)
                self.now += test_core.timedelta(seconds=30)

    @fakes.on_hidden_desktop
    def test_a_change_after_filling_is_noticed_and_not_submitted(self):
        real_fill = real_order.fill

        def fill_then_change(form, expected):
            real_fill(form, expected)
            fake.odin.form.set('price', '2.65')

        with LiveFake() as fake, mock.patch.object(real_order, 'fill', fill_then_change):
            order = self.send()
            self.check(fake, order, 'rejected', 0)
            self.assertIn('changed the form after', order.reason)

    @fakes.on_hidden_desktop
    def test_without_a_price_it_is_a_market_order(self):
        contract, real_fill, typed = ('NIFTY', '05JAN2027', '26400', 'CE'), real_order.fill, []

        def fill(form, expected):
            real_fill(form, expected)
            typed.append(form.read()['price'])

        with mock.patch.object(real_order, 'fill', fill):
            for side, price in (('BUY', ()), ('SELL', ()), ('BUY', ('0',)), ('BUY', ('2.50',))):
                self.now += test_core.timedelta(minutes=2)
                with self.subTest(side=side, price=price), LiveFake(clock=lambda: self.now) as fake:
                    trader = self.trader()
                    self.assertEqual(trader.order(side, *contract, '65', *price), 0, self.printed)
                    self.assertEqual((fake.submits, typed.pop()), (1, '2.50' if '2.50' in price else '0'))
                    words = 'at 2.50' if '2.50' in price else 'at MARKET PRICE (last price 2.70)'
                    self.assertIn(f'{side} 65 {LABEL} {words}', '\n'.join(self.printed))

    @fakes.on_hidden_desktop
    def test_pasted_market_orders_follow_each_other_without_waiting(self):
        trader, waiting = self.trader(), [True, False]
        trader.sender.watch_seconds, trader.more_waiting = 30, lambda: waiting.pop(0)
        cheap = {('NIFTY', '05JAN2027', '26450.00', 'CE'): ('10', '2.00')}  # within the order value limit
        with mock.patch.dict(test_odin_watch.KNOWN, cheap), LiveFake(clock=lambda: self.now) as fake:
            started = time.monotonic()
            for strike in ('26400', '26450'):
                self.assertEqual(trader.order('BUY', 'NIFTY', '05JAN2027', strike, 'CE', '65'), 0, self.printed)
            self.assertLess(time.monotonic() - started, 15)
            # One form for each order. Only after the last one, a form is prepared for the next line.
            self.assertEqual([key for key, _ in fake.odin.keys], [0x74, 0x70, 0x1B, 0x70, 0x1B, 0x70])
            self.assertEqual((fake.submits, waiting), (2, []))

    @fakes.on_hidden_desktop
    def test_an_order_with_a_price_is_still_watched(self):
        with LiveFake() as fake:
            started = time.monotonic()
            self.check(fake, self.send(), 'placed', 1)
            self.assertGreater(time.monotonic() - started, 0.6)

    @fakes.on_hidden_desktop
    def test_a_message_that_opens_while_the_form_closes_makes_the_order_unsure(self):
        with LiveFake(QUESTION) as fake, mock.patch.object(OdinSender, '_watch', lambda *_: ('placed', 'Submitted.')):
            order = self.send(price=0)
            self.check(fake, order, 'unsure', 1)
            self.assertIn('NOT answered: Odin95 | Price specified is lesser', order.reason)
            self.assertTrue(self.engine.stop_reason)

    @fakes.on_hidden_desktop
    def test_no_question_about_a_market_order_is_answered(self):
        for side in (BUY, SELL):
            for question in (QUESTION, QUESTION.replace('lesser', 'greater')):
                with self.subTest(side=side, question=question), LiveFake(question) as fake:
                    order = self.send(side, price=0)
                    self.check(fake, order, 'unsure', 1)
                    self.assertIn('NOT answered', order.reason)
                    self.engine.resolve(order.id, 'rejected')
                    self.engine.resume()
                    self.now += test_core.timedelta(minutes=2)

    @fakes.on_hidden_desktop
    def test_a_price_that_odin_puts_in_place_of_the_zero_is_not_submitted(self):
        real_fill = real_order.fill

        def fill_then_change(form, expected):
            real_fill(form, expected)
            fake.odin.form.set('price', '2.65')

        with LiveFake() as fake, mock.patch.object(real_order, 'fill', fill_then_change):
            order = self.send(price=0)
            self.check(fake, order, 'rejected', 0)
            self.assertIn("price: form shows '2.65', expected '0'", order.reason)

    @fakes.on_hidden_desktop
    def test_test_mode_fills_everything_in_but_never_submits(self):
        self.engine = self.make(submit=False)
        with LiveFake(QUESTION) as fake:
            order = self.send()
            self.check(fake, order, 'rejected', 0)
            self.assertEqual(order.reason, TEST_PASSED)
            shown = OrderForm(fakes.THIS_PROCESS).read()
            self.assertEqual([shown[name] for name in ('side', 'expiry', 'strike', 'option', 'quantity', 'price')],
                             ['BUY', '05JAN2027', '26400.00', 'CE', '65', '1.00'])
            for title in ('Expiry Date', 'Opt.Type', 'Strike Price', 'Total Qty', 'Price'):
                self.assertEqual(sum(line.startswith(f'  {title} ') for line in self.said), 1, title)

    def test_the_word_test_can_never_become_a_real_order(self):
        order = ['buy', 'nifty', '05jan2027', '26400', 'ce', '65', '1.00']
        done, folder = tuple(word.upper() for word in order), Path(self.folder)
        with (mock.patch.object(real_order, 'DATA', folder), mock.patch.object(real_order, 'Trader') as trader,
              mock.patch.object(real_order.ctypes.windll.shell32, 'IsUserAnAdmin', lambda: 1),
              mock.patch('builtins.print')):
            for words, action, values, testing in ((['test', *order], 'order', done, True),
                                                   (['ready', *order[:5]], 'prepare', done[:5], True),
                                                   (['test', *order[:-1]], 'order', done[:-1], True),
                                                   (order[:-1], 'order', done[:-1], False),
                                                   (order, 'order', done, False)):
                trader.reset_mock()
                real_order.main(words)
                (used, was_testing), _ = trader.call_args
                self.assertEqual((was_testing, Path(used) == folder), (testing, not testing), words)
                self.assertEqual(trader.return_value.mock_calls, [getattr(mock.call, action)(*values)])
            trader.reset_mock()
            for wrong in ([], ['ready'], ['ready', *order], ['test', 'ready', *order[:5]], ['test'], ['test', 'test', *order],
                          ['test', 'checked', 'placed'], ['tset', *order], [*order, 'test'], order[:-2]):
                self.assertEqual(real_order.main(wrong), 2, wrong)
            trader.assert_not_called()

    @fakes.on_hidden_desktop
    def test_safety_limits_apply_before_odin_is_touched(self):
        with LiveFake() as fake:
            for side, quantity, price in ((BUY, 130, 100), (BUY, 65, 300), (SELL, 65, 240), (BUY, 64, 100)):
                self.check(fake, self.send(side, quantity, price), 'refused', 0)
            self.now = self.now.replace(hour=15, minute=46)
            self.check(fake, self.send(), 'refused', 0)
            self.assertEqual(fake.odin.keys, [])

    def save(self, passwords):
        self.settings.write_text(json.dumps({'client': 'TEST1', 'passwords': passwords}), encoding='utf-8')

    def check_saved(self, passwords, tried):
        """The settings are as expected, and no password has ended up in the order log."""
        self.assertEqual(json.loads(self.settings.read_text(encoding='utf-8')),
                         {'client': 'TEST1', 'passwords': passwords, 'tried passwords': tried})
        for log in Path(self.folder).glob('*.jsonl'):
            text = log.read_text(encoding='utf-8')
            self.assertFalse(WRONG in text or RIGHT in text)

    def still_locked(self, fake, order, attempts, reason):
        self.check(fake, order, 'rejected', 0)
        self.assertIn(reason, order.reason)
        self.assertEqual(fake.attempts, attempts)
        self.assertFalse(self.engine.stop_reason)

    @fakes.on_hidden_desktop
    def test_locked_odin_is_unlocked_and_the_order_goes_out_once(self):
        self.save([RIGHT, WRONG])
        with LiveFake(lock=RIGHT) as fake:
            self.check(fake, self.send(), 'placed', 1)
            self.assertEqual(fake.attempts, [RIGHT])
            self.check_saved([RIGHT, WRONG], [])

    @fakes.on_hidden_desktop
    def test_wrong_password_is_set_aside_for_good(self):
        for on_wrong in ('clear', 'new screen'):
            self.save([WRONG, RIGHT])
            for attempts in ([WRONG, RIGHT], [RIGHT]):
                with self.subTest(on_wrong, attempts=attempts), LiveFake(lock=RIGHT, on_wrong=on_wrong) as fake:
                    self.check(fake, self.send(price=100 + 5 * len(self.engine.orders)), 'placed', 1)
                    self.assertEqual(fake.attempts, attempts)
                    self.check_saved([RIGHT], [WRONG])

    @fakes.on_hidden_desktop
    def test_unlocks_an_odin_that_is_a_separate_program(self):
        with SeparateFake(lock=RIGHT) as fake:
            order = self.send()
        self.assertEqual((order.status, fake.attempts, fake.submits), ('placed', [WRONG, RIGHT], 1), order.reason)
        self.check_saved([RIGHT], [WRONG])

    @fakes.on_hidden_desktop
    def test_lock_right_after_submitting_is_unsure_and_not_unlocked(self):
        with SeparateFake(lock_after_submit=True) as fake:
            order = self.send()
        self.assertEqual((order.status, fake.attempts, fake.submits), ('unsure', [], 1), order.reason)
        self.assertIn('Enter password to resume trading', order.reason)

    @fakes.on_hidden_desktop
    def test_no_password_is_ever_used_twice(self):
        with LiveFake(lock='Other@3') as fake:
            for price in (100, 105):
                self.still_locked(fake, self.send(price=price), [WRONG, RIGHT], 'no untried password left')
                self.engine = self.make()  # The next command starts the program again.
            self.check_saved([], [WRONG, RIGHT])

    @fakes.on_hidden_desktop
    def test_message_after_a_password_is_shown_and_not_answered(self):
        with LiveFake('Invalid password. 2 tries left.', lock=RIGHT, on_wrong='message') as fake:
            self.still_locked(fake, self.send(), [WRONG], 'Invalid password. 2 tries left.')
            self.check_saved([RIGHT], [WRONG])

    @fakes.on_hidden_desktop
    def test_no_reaction_means_wrong_so_the_next_one_is_tried(self):
        with LiveFake(lock=RIGHT, on_wrong='nothing') as fake:
            self.check(fake, self.send(), 'placed', 1)
            self.assertEqual(fake.attempts, [WRONG, RIGHT])
            self.check_saved([RIGHT], [WRONG])

    @fakes.on_hidden_desktop
    def test_no_reaction_to_any_password_stops_with_an_empty_box(self):
        with LiveFake(lock='Other@3', on_wrong='nothing') as fake:
            for price in (100, 105):
                self.still_locked(fake, self.send(price=price), [WRONG, RIGHT], 'no untried password left')
                self.assertEqual(fakes.odin_form.text_of(fake.box), '')
            self.check_saved([], [WRONG, RIGHT])

    @fakes.on_hidden_desktop
    def test_other_password_questions_are_left_alone(self):
        for changes in ({'lock_text': 'Enter your login password'}, {'lock_style': 0}):
            with self.subTest(changes), LiveFake(lock=RIGHT, **changes) as fake:
                order = self.send(price=100 + 5 * len(self.engine.orders))
                self.still_locked(fake, order, [], 'Answer it first')
                self.assertEqual(fakes.odin_form.text_of(fake.box), '')

    @fakes.on_hidden_desktop
    def test_bad_settings_mean_not_sent(self):
        with LiveFake(lock=RIGHT) as fake:
            for content, reason in (('{', 'cannot be read'), ('[]', 'cannot be read'),
                                    ('{"client": "TEST1"}', 'no untried password left'),
                                    ('{"passwords": "Right@2"}', 'not lists'),
                                    ('{"passwords": ["Right@2\\r"]}', 'not lists')):
                with self.subTest(content):
                    self.settings.write_text(content, encoding='utf-8')
                    order = self.send(price=100 + 5 * len(self.engine.orders))
                    self.still_locked(fake, order, [], reason)
                    self.now += test_core.timedelta(seconds=30)

    @fakes.on_hidden_desktop
    def test_odin_not_open_means_not_sent(self):
        order = self.send()
        self.assertEqual(order.status, 'rejected')
        self.assertFalse(self.engine.stop_reason)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--fake']:
        SeparateFake.run(sys.argv[2])
    else:
        unittest.main()
