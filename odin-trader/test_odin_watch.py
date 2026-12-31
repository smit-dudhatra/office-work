"""Checks odin_watch.py against a fake ODIN on an invisible desktop. Never touches the real ODIN.

Run:  python -m unittest test_odin_watch -v
"""
import ctypes
import math
import threading
import time
import unittest
from ctypes import wintypes
from datetime import timedelta
from pathlib import Path
from unittest import mock

import odin_watch
import test_odin_form as fakes
from core import now_ist, to_paise
from odin_form import FIELDS, FormError, OrderForm, expected_form, text_of, user32
from odin_watch import (KEYS, MARKET_FIELDS, MARKET_TIME, PICTURE_FIELDS, Odin, choose, open_form,
                        show_contract)

F1, F2, F5, ESC, ENTER = (KEYS[key][0] for key in ('BUY', 'SELL', 'F5', 'Esc', 'Enter'))
CONTRACT = ('NIFTY', '05JAN2027', '26400', 'CE', '9')
FAR_CONTRACT = ('NIFTY', '12JAN2027', '25750', 'PE', '44150')
NEXT_STRIKE = ('NIFTY', '05JAN2027', '26450', 'CE', '10')
# Contract number and last price of what the fake shows. Everything else is 44150 at 641.75.
KNOWN = {('NIFTY', '05JAN2027', '26400.00', 'CE'): ('9', '2.70'),
         ('NIFTY', '05JAN2027', '26450.00', 'CE'): ('10', '1,002.10'),
         ('NIFTY', '12JAN2027', '25750.00', 'CE'): ('11', '250.00')}
ANYTHING_ELSE = '44150', '641.75'
# What each market watch row is: instrument, symbol, expiry, strike, option.
OPTION = ('OPTIDX', 'NIFTY', '12JAN2027', '25750.00', 'PE')
SHARE, OTHER_INDEX = ('', 'SBIN', '', '', ''), ('OPTIDX', 'BANKNIFTY', '05JAN2027', '26400.00', 'CE')
STRIKES = ('25750.00', '26350.00', '26400.00', '26450.00')
WM_COMMAND, CBN_SELCHANGE = 0x0111, 1
DialogProc = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p]
user32.PeekMessageW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_void_p]


class WindowClass(ctypes.Structure):  # WNDCLASSW
    _fields_ = [('style', wintypes.UINT), ('proc', ctypes.c_void_p), ('extra', ctypes.c_int * 2),
                ('handles', ctypes.c_void_p * 4), ('menu', wintypes.LPCWSTR), ('name', wintypes.LPCWSTR)]


# Windows only keeps track of the active inner window if it has this standard behaviour, as in ODIN.
INNER_CLASS = WindowClass(proc=ctypes.cast(user32.DefMDIChildProcW, ctypes.c_void_p).value, name='FakeInner')
assert user32.RegisterClassW(ctypes.byref(INNER_CLASS))


def odins_own_price(side, last_price):
    """What ODIN fills in for a contract: 1% worse than its last price, on a 5 paise step."""
    steps = to_paise(last_price) * (101 if side == 'BUY' else 99) / 500
    return f'{(math.ceil(steps) if side == "BUY" else math.floor(steps)) * 5 / 100:.2f}'


def set_dialog_proc(window, function):
    """Let a function handle the messages a dialog gets. Keep the result: Windows calls it later."""
    proc = DialogProc(function)
    user32.SetWindowLongPtrW(window, ctypes.sizeof(ctypes.c_void_p), proc)
    return proc


class FakeTerminal:
    """ODIN's main window with a market watch. F5 opens Market Picture, and F1 or F2 there the form.

    All of it must be used on one thread. `form` changes fields of the order form that opens.
    """
    _window = staticmethod(fakes.FakeOdin._window)

    def __init__(self, rows=(OPTION,), ignore=(), expiry_moves_strike=True, needs_enter=False,
                 number=None, after_open=None, busy=0, frozen_market=False, clock=now_ist,
                 form_strikes=STRIKES, **form):
        self.rows, self.ignore, self.needs_enter, self.number = rows, ignore, needs_enter, number
        self.expiry_moves_strike, self.after_open, self.form_changes = expiry_moves_strike, after_open, form
        self.frozen_market, self.clock, self.form_strikes = frozen_market, clock, form_strikes
        self.refill = odins_own_price  # gives the price for a changed contract, or None for no change
        self.busy = busy  # how many seconds it answers nothing after F1, F2, F5 and Esc
        self.keys, self.picture, self.form, self.boxes = [], None, None, {}
        ctypes.WinDLL('comctl32').InitCommonControls()
        child = fakes.WS_VISIBLE | fakes.WS_CHILD
        self.main = self._window('#32770', 'ODIN Client Ver', fakes.WS_VISIBLE, None, 0)
        create = (ctypes.c_void_p * 2)(None, 50000)  # CLIENTCREATESTRUCT
        self.area = user32.CreateWindowExW(0, 'MDICLIENT', '', child, 0, 0, 900, 700, self.main, 59648,
                                           None, create)
        assert self.area
        self.watch = self._inside('5 JANUARY  - Market Watch')
        self.list = self._window('SysListView32', '', child | 0x0001, self.watch, 59648)
        for number in range(len(rows)):
            # As in ODIN, the rows are not told what they are: nothing may depend on reading them.
            user32.SendMessageW(self.list, 0x104D, 0, ctypes.byref(odin_watch.ListItem(row=number)))

    def _inside(self, title):
        window = user32.CreateWindowExW(0x40, 'FakeInner', title, fakes.WS_VISIBLE | fakes.WS_CHILD, 0, 0,
                                        600, 300, self.area, None, None, None)
        assert window
        self._activate(window)
        return window

    def _activate(self, window):
        user32.SendMessageW(self.area, 0x0222, window, None)

    def _active(self):
        return user32.SendMessageW(self.area, 0x0229, 0, None)

    def key(self, window, key):
        """React to a key like ODIN. Returns True if it was one of the keys that do something."""
        if key not in (F1, F2, F5, ESC, ENTER):
            return False
        where = ('list' if window == self.list else 'picture' if self.picture and window == self.view
                 else 'strike' if window == self.boxes.get('strike')
                 else 'form' if self.form and window == self.form.controls['price'] else 'elsewhere')
        self.keys.append((key, where))
        if key in self.ignore:
            return True
        time.sleep(self.busy)
        if key == F5 and where == 'list' and self._active() == self.watch:
            self._show_picture(self.rows[user32.SendMessageW(self.list, 0x100C, 0xFFFFFFFFFFFFFFFF, 2)])
        elif key in (F1, F2) and where == 'picture' and self._active() == self.picture:
            self._open_form('BUY' if key == F1 else 'SELL')
        elif key == ENTER and where == 'strike':
            self._load()
        elif key == ESC and where == 'form':
            user32.DestroyWindow(user32.GetParent(self.form.controls['price']))
            self.form = None
        return True

    def _show_picture(self, row):
        instrument, symbol, expiry, strike, option = row
        child = fakes.WS_VISIBLE | fakes.WS_CHILD
        if not self.picture:
            self.picture = self._inside('Market Picture for')
            self.view = self._window('#32770', '', child, self.picture, 59648)
            for name, number in PICTURE_FIELDS.items():
                kind = 'EDIT' if name in ('instrument', 'symbol', 'contract number') else 'COMBOBOX'
                self.boxes[name] = self._window(kind, '', child | (2 if kind == 'COMBOBOX' else 0), self.view, number)
            for name, number in MARKET_FIELDS.items():
                self.boxes[name] = self._window('STATIC', '', child, self.view, number)
            for name, items in (('expiry', ('05JAN2027', '12JAN2027')), ('strike', STRIKES), ('option', ('CE', 'PE'))):
                for item in items:
                    user32.SendMessageW(self.boxes[name], 0x0143, 0, ctypes.c_wchar_p(item))
            self._proc = set_dialog_proc(self.view, self._on_picture)
        for name, value in (('exchange', 'NSE'), ('segment', 'O' if instrument else 'C'), ('instrument', instrument),
                            ('symbol', symbol), ('expiry', expiry), ('strike', strike), ('option', option)):
            self._set(name, value)
        self._load()
        self._activate(self.picture)

    def _on_picture(self, _, message, wparam, __):
        if message == WM_COMMAND and wparam >> 16 == CBN_SELCHANGE and self.picture:
            if wparam & 0xFFFF == PICTURE_FIELDS['expiry'] and self.expiry_moves_strike:
                self._set('strike', STRIKES[0])
            if not self.needs_enter:
                self._load()
        return 0

    def _load(self):
        """The contract number and the market follow what is chosen."""
        chosen = tuple(text_of(self.boxes[name]) for name in ('symbol', 'expiry', 'strike', 'option'))
        number, price = KNOWN.get(chosen, ANYTHING_ELSE)
        self._set('contract number', self.number or number)
        if not self.frozen_market or not text_of(self.boxes['last price']):
            now = self.clock().strftime(MARKET_TIME)
            for name, value in (('last price', price), ('last trade', now), ('updated', now), ('volume', ' '.join(chosen))):
                self._set(name, value)

    def _set(self, name, value):
        user32.SendMessageW(self.boxes[name], 0x000C, 0, ctypes.c_wchar_p(value))

    def _open_form(self, side):
        shown = {name: text_of(self.boxes[name]) for name in ('symbol', 'expiry', 'strike', 'option')}
        self.form = fakes.FakeOdin(main=self.area, **{'side': side, **shown, **self.form_changes})
        for name, items in (('expiry', ('05JAN2027', '12JAN2027')), ('strike', self.form_strikes), ('option', ('CE', 'PE'))):
            for item in items:
                user32.SendMessageW(self.form.controls[name], 0x0143, 0, ctypes.c_wchar_p(item))
        self._form_proc = set_dialog_proc(user32.GetParent(self.form.controls['price']), self._on_form)
        if self.after_open:
            self.after_open(self.form)

    def _on_form(self, _, message, wparam, __):
        """Another contract in the form: ODIN fills in a price itself, and a new expiry moves the strike."""
        if message == WM_COMMAND and wparam >> 16 == CBN_SELCHANGE and self.form:
            if wparam & 0xFFFF == FIELDS['expiry']:
                self.form.set('strike', self.form_strikes[0])
            shown = {name: text_of(self.form.controls[name]) for name in ('symbol', 'expiry', 'strike', 'option', 'side')}
            side = shown.pop('side')
            price = self.refill(side, KNOWN.get(tuple(shown.values()), ANYTHING_ELSE)[1])
            if price is not None:
                self.form.set('price', price)
        return 0

    def close(self):
        user32.DestroyWindow(self.main)


class RunningTerminal:
    """A FakeTerminal on its own thread, which only reacts to keys."""

    def __init__(self, **options):
        self.options, self.ready, self.done = options, threading.Event(), threading.Event()

    def __enter__(self):
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        assert self.ready.wait(10)
        return self.odin

    def __exit__(self, *_):
        self.done.set()
        self.thread.join(10)

    def _run(self):
        fakes.enter_hidden_desktop()
        self.odin = FakeTerminal(**self.options)
        self.ready.set()
        message = wintypes.MSG()
        while fakes.running(self.done):
            while user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                if message.message != 0x0100 or not self.odin.key(message.hWnd, message.wParam):
                    user32.DispatchMessageW(ctypes.byref(message))
        self.odin.close()


@mock.patch.multiple(odin_watch, OPEN_SECONDS=2, CONTRACT_SECONDS=2, ROW_SECONDS=0.6, PROOF_SECONDS=0.6, ENTER_AFTER_SECONDS=0.5)
class WatchTest(unittest.TestCase):
    odin = None

    def open(self, side='BUY', contract=CONTRACT, client='TEST1'):
        self.said = []
        if not self.odin or not self.odin.is_open():
            self.odin = Odin(fakes.THIS_PROCESS)
        self.picture = show_contract(self.odin, *contract, self.said.append)
        open_form(self.odin, self.picture, side, expected_form(side, *contract[:4], '', '', client), self.said.append)
        self.picture.wait_for_price()
        return OrderForm(fakes.THIS_PROCESS).read()

    def fails(self, words, **options):
        with RunningTerminal(**options) as odin:
            with self.assertRaisesRegex(FormError, words):
                self.open()
            return odin.keys

    @fakes.on_hidden_desktop
    def test_any_strike_becomes_the_right_form(self):
        for side, key in (('BUY', F1), ('SELL', F2)):
            with self.subTest(side), RunningTerminal() as odin:
                shown = self.open(side)
                self.assertEqual([shown[name] for name in ('side', 'symbol', 'expiry', 'strike', 'option')],
                                 [side, 'NIFTY', '05JAN2027', '26400.00', 'CE'])
                self.assertEqual(odin.keys, [(F5, 'list'), (key, 'picture')])

    @fakes.on_hidden_desktop
    def test_a_prepared_form_is_used_as_it_is(self):
        with RunningTerminal() as odin:
            first, keys = self.open(), list(odin.keys)
            self.assertEqual(self.open(), first)
            self.assertEqual(odin.keys, keys)
            self.assertEqual(self.said, [])

    @fakes.on_hidden_desktop
    def test_windows_that_were_closed_or_changed_by_hand_are_found_out(self):
        with RunningTerminal() as odin:
            self.open()
            user32.PostMessageW(odin.form.controls['price'], 0x0100, ESC, 1)  # The user closes the form,
            while odin.form:
                time.sleep(0.01)
            self.assertEqual(self.open()['strike'], '26400.00')
            odin.form.set('strike', '26450.00')  # changes it,
            self.assertEqual(self.open()['strike'], '26400.00')
            odin._set('strike', '25750.00')  # or changes Market Picture.
            odin._load()
            self.assertEqual(self.open()['strike'], '26400.00')
            self.assertEqual([key for key, _ in odin.keys], [F5, F1, ESC, F1])  # The rest is put right as it is.

    @fakes.on_hidden_desktop
    def test_another_contract_is_changed_in_the_open_form(self):
        for side, first, second, price in (('BUY', CONTRACT, NEXT_STRIKE, '1012.15'), ('SELL', FAR_CONTRACT, CONTRACT, '2.65'),
                                           ('BUY', CONTRACT, FAR_CONTRACT, '648.20')):
            with self.subTest(side, contract=second), RunningTerminal() as odin:
                self.open(side, first)
                self.assertFalse(self.odin.switched)
                keys = list(odin.keys)
                shown = self.open(side, second)
                self.assertEqual([shown[name] for name in ('expiry', 'strike', 'option', 'side', 'price')],
                                 [second[1], second[2] + '.00', second[3], side, price])
                self.assertEqual(odin.keys, keys)  # No key was pressed, so nothing closed or opened.
                self.assertEqual(text_of(self.picture._handles['contract number']), second[4])
                self.assertEqual((self.odin.switched, self.odin.unproven), (True, False))
                self.assertIn(f'Proof: ODIN filled in {price}, last price', self.said[-1])

    def reopened(self, odin, side='BUY'):
        self.assertEqual(odin.keys[2:], [(ESC, 'form'), (F1 if side == 'BUY' else F2, 'picture')])
        self.assertEqual((self.odin.switched, self.odin.unproven), (False, False))

    def not_proven(self, *prices):
        """prices: what ODIN fills in after a change, for a contract with a last price of 1,002.10."""
        for price in prices:
            with self.subTest(price), RunningTerminal() as odin:
                self.open()
                odin.refill = lambda *_: price
                self.assertEqual(self.open(contract=NEXT_STRIKE)['strike'], '26450.00')
                self.reopened(odin)
                self.assertIn('NOT proven', '\n'.join(self.said))

    @fakes.on_hidden_desktop
    def test_no_new_price_from_odin_opens_a_new_form(self):
        self.not_proven(None, '')

    @fakes.on_hidden_desktop
    def test_a_price_of_another_contract_opens_a_new_form(self):
        self.not_proven('2.75', '1032.20', '972.00')

    @fakes.on_hidden_desktop
    def test_only_a_price_after_the_last_change_is_proof(self):
        same_price = ('NIFTY', '05JAN2027', '25750', 'PE', '44150')
        # First the price stays the same. Then it changes, but only for the contract halfway (25750 CE).
        for first, second in ((same_price, FAR_CONTRACT), (CONTRACT, same_price)):
            with self.subTest(second), RunningTerminal() as odin:
                self.open(contract=first)
                odin.form.set('price', '648.20' if first == same_price else '2.50')
                shown = self.open(contract=second)
                self.assertEqual((shown['expiry'], shown['strike'], shown['option']), (second[1], '25750.00', 'PE'))
                self.reopened(odin)

    @fakes.on_hidden_desktop
    def test_without_a_live_price_nothing_is_proven(self):
        with RunningTerminal() as odin:
            self.open()
            odin.frozen_market = True
            odin.refill = lambda *_: '2.70'  # fits the price of the old contract, which is still showing
            odin.form.set('price', '1.00')
            with self.assertRaisesRegex(FormError, 'no live price'):
                self.open(contract=NEXT_STRIKE)
            self.assertIn('last price not known yet', '\n'.join(self.said))

    @fakes.on_hidden_desktop
    def test_an_unproven_form_is_never_used_later(self):
        with RunningTerminal(ignore=(ESC,)) as odin:
            self.open()
            odin.refill = lambda *_: None
            for attempt in range(2):  # The second time, everything in the form looks right already.
                with self.assertRaisesRegex(FormError, 'did not close with Esc'):
                    self.open(contract=NEXT_STRIKE)
                self.assertEqual(text_of(odin.form.controls['strike']), '26450.00')
            odin.ignore = ()
            self.open(contract=NEXT_STRIKE)
            self.assertEqual(odin.keys[2:], [(ESC, 'form')] * 3 + [(F1, 'picture')])

    @fakes.on_hidden_desktop
    def test_a_form_that_cannot_be_changed_is_closed_first_and_f5_is_not_needed_again(self):
        for side, contract, options in (('SELL', CONTRACT, {}), ('SELL', NEXT_STRIKE, {}),
                                        ('BUY', NEXT_STRIKE, dict(form_strikes=('26400.00',)))):
            with self.subTest(side, contract=contract), RunningTerminal(**options) as odin:
                self.open('BUY')
                shown = self.open(side, contract)
                self.assertEqual((shown['side'], shown['strike']), (side, contract[2] + '.00'))
                self.reopened(odin, side)

    def test_which_price_fits(self):
        for filled_in, last, right in (('1.25', 120, True), ('514.40', 50965, True), ('529.50', 52425, True),
                                       ('504.55', 50965, True), ('1,012.15', 100210, True), ('0.10', 5, True),
                                       ('1.50', 120, False), ('0.90', 120, False), ('529.50', 50965, False),
                                       ('0.90', 50965, False), ('', 120, False), ('x', 120, False), ('0.00', 120, False)):
            self.assertEqual(odin_watch.fits(filled_in, last), right, (filled_in, last))

    @fakes.on_hidden_desktop
    def test_enter_is_never_pressed_while_a_form_is_open(self):
        with RunningTerminal(needs_enter=True) as odin:
            self.open()
            del odin.keys[:]
            self.assertEqual(self.open(contract=NEXT_STRIKE)['strike'], '26450.00')
            self.assertEqual(odin.keys, [(ESC, 'form'), (ENTER, 'strike'), (F1, 'picture')])

    @fakes.on_hidden_desktop
    def test_only_the_three_lists_can_be_changed(self):
        with RunningTerminal() as odin:
            self.open()
            for name in ('price', 'quantity', 'client', 'side'):
                with self.assertRaisesRegex(FormError, 'not a list'):
                    self.odin.form.list_box(name)
            for box, name in ((odin.form.controls['price'], 'strike'), (odin.form.submit, 'strike'),
                              (odin.form.controls['strike'], 'expiry')):
                with self.assertRaisesRegex(FormError, 'This is not the'):
                    choose(box, name, '26400')

    @fakes.on_hidden_desktop
    def test_reads_the_price_of_the_right_contract(self):
        with RunningTerminal() as odin:
            for contract, price in ((CONTRACT, 270), (NEXT_STRIKE, 100210), (CONTRACT, 270)):
                self.open(contract=contract)
                self.assertEqual(self.picture.quote().ltp, price)
            self.assertLess(abs((self.picture.quote().time - now_ist()).total_seconds()), 30)
            for box, text in (('last price', ''), ('last price', '0.00'), ('last trade', ''), ('updated', 'x')):
                odin._load()
                self.assertIsNotNone(self.picture.quote())
                odin._set(box, text)
                self.assertIsNone(self.picture.quote(), (box, text))

    @fakes.on_hidden_desktop
    def test_an_old_or_stuck_price_is_never_accepted(self):
        for options in (dict(frozen_market=True), dict(clock=lambda: now_ist() - timedelta(minutes=5))):
            with self.subTest(options):
                self.fails('no live price', **options)

    @fakes.on_hidden_desktop
    def test_rows_that_are_something_else_are_skipped(self):
        with RunningTerminal(rows=(SHARE, OTHER_INDEX, OPTION)) as odin:
            self.assertEqual(self.open()['strike'], '26400.00')
            self.assertEqual(odin.keys, [(F5, 'list')] * 3 + [(F1, 'picture')])
        keys = self.fails('None of the 2 rows', rows=(SHARE, OTHER_INDEX))
        self.assertEqual(keys, [(F5, 'list')] * 2)
        self.assertEqual(self.fails('None of the 0 rows', rows=()), [])

    @fakes.on_hidden_desktop
    def test_enter_loads_the_contract_if_choosing_it_is_not_enough(self):
        with RunningTerminal(needs_enter=True) as odin:
            self.assertEqual(self.open()['strike'], '26400.00')
            self.assertEqual(odin.keys, [(F5, 'list'), (ENTER, 'strike'), (F1, 'picture')])

    @fakes.on_hidden_desktop
    def test_wrong_contract_number_never_opens_a_form(self):
        keys = self.fails("right contract(.|\n)*contract number: form shows '44151'", number='44151')
        self.assertNotIn(F1, [key for key, _ in keys])

    @fakes.on_hidden_desktop
    def test_a_strike_that_odin_does_not_have_never_opens_a_form(self):
        with RunningTerminal() as odin:
            with self.assertRaisesRegex(FormError, 'right contract(.|\n)*strike'):
                self.open(contract=('NIFTY', '05JAN2027', '99999', 'CE', '9'))
            self.assertNotIn(F1, [key for key, _ in odin.keys])

    @fakes.on_hidden_desktop
    def test_windows_that_do_not_open_or_close_are_noticed(self):
        self.fails('Market Picture did not open', ignore=(F5,))
        self.fails('did not open(.|\n)*Forms found: 0', ignore=(F1,))
        with RunningTerminal(ignore=(ESC,)) as odin:
            self.open('BUY')
            with self.assertRaisesRegex(FormError, 'did not close with Esc'):
                self.open('SELL')
            self.assertEqual(odin.keys[2:], [(ESC, 'form')])

    @fakes.on_hidden_desktop
    def test_wrong_form_is_noticed(self):
        for name, value in (('strike', '26450.00'), ('expiry', '12JAN2027'), ('option', 'PE'), ('client', 'OTHER')):
            with self.subTest(name):
                self.fails(f'did not open(.|\n)*{name}', **{name: value})

    @fakes.on_hidden_desktop
    def test_a_message_in_odin_stops_everything(self):
        with RunningTerminal() as odin:
            user32.EnableWindow(odin.main, False)
            with self.assertRaisesRegex(FormError, 'NOT answered'):
                self.open()
            self.assertNotIn(F1, [key for key, _ in odin.keys])

    @fakes.on_hidden_desktop
    def test_a_busy_odin_is_given_time(self):
        with (mock.patch.object(odin_watch, 'OPEN_SECONDS', 4), RunningTerminal(busy=1.3) as odin):
            self.open('BUY')
            self.assertEqual(self.open('SELL')['side'], 'SELL')
            self.assertEqual(odin.keys, [(F5, 'list'), (F1, 'picture'), (ESC, 'form'), (F2, 'picture')])

    @fakes.on_hidden_desktop
    def test_right_just_before_the_time_limit_is_still_right(self):
        with RunningTerminal():
            odin, started = Odin(fakes.THIS_PROCESS), time.monotonic()
            self.assertTrue(odin.steady(lambda: time.monotonic() - started > 0.4, 0.5, hold=0.3))
            self.assertFalse(odin.steady(lambda: False, 0.2))
            started = time.monotonic()
            self.assertFalse(odin.steady(lambda: 0.1 < time.monotonic() - started < 0.3, 0.2, hold=0.4))

    @fakes.on_hidden_desktop
    def test_odin_must_be_open(self):
        with self.assertRaisesRegex(FormError, 'not open'):
            self.open()

    def test_there_is_no_way_to_submit(self):
        source = Path(odin_watch.__file__).read_text(encoding='utf-8')
        for word in ('18265', 'BM_CLICK', 'SendInput', 'keybd_event', 'mouse_event', 'import real_order'):
            self.assertNotIn(word, source)
        # One notice, only from an expiry, strike or CE/PE list, and Enter only in Market Picture's strike box.
        self.assertEqual(source.count('WM_COMMAND, CBN_SELCHANGE << 16 | number'), 1)
        self.assertEqual(source.count('WM_COMMAND'), 2)
        self.assertEqual(source.count("'Enter'"), 2)
        self.assertEqual(source.count("press(self._handles['strike'], 'Enter')"), 1)
        self.assertFalse(set(PICTURE_FIELDS.values()) & {FIELDS['price'], FIELDS['quantity'], 18265})


if __name__ == '__main__':
    unittest.main()
