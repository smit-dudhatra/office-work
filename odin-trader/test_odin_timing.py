"""Checks odin_timing.py against the fake order form. Never looks at the real ODIN.

Run:  python -m unittest test_odin_timing -v
"""
import ctypes
import unittest
from pathlib import Path
from unittest import mock

import odin_timing
from odin_form import FIELDS, FormError
from odin_timing import TimingForm, run
from test_odin_form import SUBMIT_ID, THIS_PROCESS, FakeOdin, on_hidden_desktop, user32

STRIKES = ('26300.00', '26350.00', '26400.00', '26450.00', '26500.00')
WindowProc = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t,
                                ctypes.c_ssize_t)
user32.SetWindowLongPtrW.restype = ctypes.c_void_p
user32.SetWindowLongPtrW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
user32.CallWindowProcW.restype = ctypes.c_ssize_t
user32.CallWindowProcW.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t,
                                   ctypes.c_ssize_t]


class FakeOdinWithStrikes(FakeOdin):
    """Also has a strike list, and like ODIN may react when it is told about a new strike."""

    def __init__(self, strikes=STRIKES, on_strike=None, **changes):
        super().__init__(**changes)
        self.commands = []  # every (control, notice) the form was sent
        for strike in strikes:
            user32.SendMessageW(self.controls['strike'], 0x0143, 0, ctypes.c_wchar_p(strike))

        def handle(window, message, wparam, lparam):
            if message == 0x0111:
                self.commands.append((wparam & 0xFFFF, wparam >> 16))
                if self.commands[-1] == (FIELDS['strike'], 1) and on_strike:
                    on_strike(self)
            return user32.CallWindowProcW(self._old, window, message, wparam, lparam)

        self._frame = user32.GetParent(self.controls['strike'])
        self._handle = WindowProc(handle)  # Kept, or Python would delete it while Windows uses it.
        self._old = user32.SetWindowLongPtrW(self._frame, -4,
                                             ctypes.cast(self._handle, ctypes.c_void_p))

    def close(self):
        user32.SetWindowLongPtrW(self._frame, -4, self._old)
        super().close()


def new_price(fake):
    fake.set('price', '2.65')


@mock.patch.multiple(odin_timing, SETTLE_SECONDS=0.01, HOLD_SECONDS=0.01)
class OdinTimingTest(unittest.TestCase):
    def go(self, fake, rounds=4, client='TEST1'):
        self.said = []
        try:
            return run(TimingForm(process=THIS_PROCESS), client, rounds, self.said.append)
        finally:
            self.form = TimingForm(process=THIS_PROCESS).read()
            fake.close()

    @on_hidden_desktop
    def test_changes_strike_fills_and_never_presses_submit(self):
        fake = FakeOdinWithStrikes(on_strike=new_price)
        results = self.go(fake, rounds=6)
        self.assertEqual([reacted for _, reacted in results], [['price']] * 6)
        self.assertEqual((self.form['quantity'], self.form['price']), ('65', '0.10'))
        self.assertNotEqual(self.form['strike'], '26400.00')
        self.assertEqual(fake.commands.count((FIELDS['strike'], 1)), 6)
        self.assertNotIn(SUBMIT_ID, [control for control, _ in fake.commands])
        self.assertNotIn('WARNING', '\n'.join(self.said))

    @on_hidden_desktop
    def test_warns_when_only_the_strike_box_changes(self):
        self.go(FakeOdinWithStrikes(), rounds=1)
        self.assertIn('WARNING: in 1 rounds', '\n'.join(self.said))

    @on_hidden_desktop
    def test_an_unsuitable_form_is_left_alone(self):
        for changes, words in ((dict(side='SELL'), 'side'), (dict(client='OTHER'), 'client'),
                               (dict(product='Intraday'), 'product'),
                               (dict(symbol='SBIN'), 'supported'), (dict(quantity=''), 'quantity'),
                               (dict(strikes=()), 'too few'), (dict(strikes=STRIKES[2:4]), 'too few')):
            fake = FakeOdinWithStrikes(**changes)
            with self.assertRaisesRegex(FormError, words):
                self.go(fake)
            self.assertEqual((self.form['strike'], self.form['price']), ('26400.00', '2.65'), changes)
            self.assertEqual(fake.commands, [], changes)

    @on_hidden_desktop
    def test_stops_when_a_new_strike_changes_the_contract(self):
        fake = FakeOdinWithStrikes(on_strike=lambda f: f.set('expiry', '12JAN2027'))
        with self.assertRaisesRegex(FormError, 'expiry'):
            self.go(fake)
        self.assertEqual(self.form['price'], '0.10')  # The next price was not typed.
        self.assertIn('Finished 0 of 4', '\n'.join(self.said))

    @on_hidden_desktop
    def test_stops_when_odin_changes_the_form_after_it_was_filled(self):
        fake, real_fill = FakeOdinWithStrikes(on_strike=new_price), odin_timing.fill

        def fill_then_change(form, expected):
            real_fill(form, expected)
            new_price(fake)

        with mock.patch.object(odin_timing, 'fill', fill_then_change):
            with self.assertRaisesRegex(FormError, 'AFTER it was filled(.|\n)*price'):
                self.go(fake)

    def test_there_is_no_way_to_submit(self):
        source = Path(odin_timing.__file__).read_text(encoding='utf-8')
        for word in (str(SUBMIT_ID), 'WM_KEYDOWN', 'BM_CLICK', 'SendInput', 'keybd_event',
                     'mouse_event', 'PostMessage', 'VK_RETURN'):
            self.assertNotIn(word, source)
        self.assertEqual(source.count('WM_COMMAND, CBN_SELCHANGE << 16 | FIELDS'), 1)
        self.assertEqual(source.count('WM_COMMAND'), 2)  # where it is defined, and that one use


if __name__ == '__main__':
    unittest.main()
