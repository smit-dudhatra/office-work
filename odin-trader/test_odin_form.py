"""Checks odin_form.py against a fake order form. Never looks at the real ODIN.

Run:  python -m unittest test_odin_form -v
The fake form is made of the same kinds of Windows boxes, with the same IDs, on an invisible
desktop, so nothing appears on the screen.
"""
import ctypes
import os
import sys
import threading
import unittest
from ctypes import wintypes
from pathlib import Path

import odin_form
from odin_form import FIELDS, FormError, OrderForm, differences, expected_form, fill

user32 = ctypes.WinDLL('user32')
user32.CreateDesktopW.restype = wintypes.HANDLE
user32.CreateDesktopW.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p,
                                  wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
user32.SetThreadDesktop.argtypes = [wintypes.HANDLE]
user32.CreateWindowExW.restype = wintypes.HWND
user32.CreateWindowExW.argtypes = [
    wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_int, ctypes.c_int,
    ctypes.c_int, ctypes.c_int, wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p]
user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p]
WS_VISIBLE, WS_CHILD, CBS_DROPDOWN = 0x10000000, 0x40000000, 0x0002
SUBMIT_ID = 18265
THIS_PROCESS = Path(sys.executable).name.lower()
GOOD = dict(side='BUY', symbol='NIFTY', expiry='05JAN2027', strike='26400', option='CE',
            quantity='65', price='1.00', client='TEST1')
COMBOS = ('exchange', 'book', 'expiry', 'strike', 'option', 'account type', 'product', 'validity')


def enter_hidden_desktop(owner=None):
    """Move this thread to an invisible desktop, so its windows never appear on the screen."""
    desktop = user32.CreateDesktopW(f'odin_form_test_{owner or os.getpid()}', None, None, 0, 0x10000000, None)
    if not desktop or not user32.SetThreadDesktop(desktop):
        raise RuntimeError('No hidden desktop')


def running(done):
    """True until `done` is set. Waits for the next message, so that a fake answers at once, like ODIN."""
    user32.MsgWaitForMultipleObjects(0, None, False, 20, 0x04FF)
    return not done.is_set()


def on_hidden_desktop(test):
    """Run a test on its own thread, attached to an invisible desktop."""
    def run(self):
        failures = []

        def body():
            try:
                enter_hidden_desktop()
                test(self)
            except BaseException as error:
                failures.append(error)

        thread = threading.Thread(target=body)
        thread.start()
        thread.join()
        if failures:
            raise failures[0]
    return run


class FakeOdin:
    def __init__(self, title='Derivatives Order Entry   ', main=None, **changes):
        values = {**expected_form(**GOOD), 'strike': '26400.00', 'price': '2.65', **changes}
        self.main = main or self._window('#32770', 'ODIN', WS_VISIBLE, None, 0)
        frame = self._window('#32770', title, WS_VISIBLE | WS_CHILD, self.main, 65282)
        self.controls = {}
        for name, number in FIELDS.items():
            kind = 'STATIC' if name == 'side' else 'COMBOBOX' if name in COMBOS else 'EDIT'
            style = WS_VISIBLE | WS_CHILD | (CBS_DROPDOWN if name in COMBOS else 0)
            self.controls[name] = self._window(kind, '', style, frame, number)
            self.set(name, values[name])
        self.submit = self._window('BUTTON', 'S&ubmit', WS_VISIBLE | WS_CHILD, frame, SUBMIT_ID)

    @staticmethod
    def _window(kind, text, style, parent, number):
        handle = user32.CreateWindowExW(0, kind, text, style, 0, 0, 200, 40, parent, number, None, None)
        assert handle, ctypes.GetLastError()
        return handle

    def set(self, name, value):
        user32.SendMessageW(self.controls[name], 0x000C, 0, ctypes.c_wchar_p(value))

    def close(self):
        user32.DestroyWindow(self.main)


class OdinFormTest(unittest.TestCase):
    def open(self, **changes):
        fake = FakeOdin(**changes)
        return fake, OrderForm(process=THIS_PROCESS)

    @on_hidden_desktop
    def test_fills_price_and_quantity_and_leaves_the_rest(self):
        fake, form = self.open(quantity='130')
        before = form.read()
        fill(form, expected_form(**GOOD))
        after = form.read()
        self.assertEqual((after['quantity'], after['price']), ('65', '1.00'))
        self.assertEqual({k: v for k, v in before.items() if k not in odin_form.TYPED},
                         {k: v for k, v in after.items() if k not in odin_form.TYPED})
        fake.close()

    @on_hidden_desktop
    def test_any_wrong_field_means_nothing_is_typed(self):
        wrong = dict(side='SELL', symbol='BANKNIFTY', expiry='12JAN2027', strike='26450.00',
                     option='PE', client='OTHER', product='Intraday', validity='IOC',
                     exchange='BSE', book='SL', instrument='FUTIDX')
        wrong['account type'], wrong['trigger price'] = 'PRO', '2.00'
        fake, form = self.open()
        for name, value in wrong.items():
            right = form.read()[name]
            fake.set(name, value)
            with self.assertRaisesRegex(FormError, f'Nothing was changed(.|\n)*{name}'):
                fill(form, expected_form(**GOOD))
            self.assertEqual(form.read()['price'], '2.65', name)
            fake.set(name, right)
        fill(form, expected_form(**GOOD))  # With every field right again, it does fill.
        fake.close()

    @on_hidden_desktop
    def test_a_box_that_does_not_take_the_digits_is_noticed(self):
        fake, form = self.open()
        user32.SendMessageW(fake.controls['price'], 0x00CF, 1, None)  # read-only
        with self.assertRaisesRegex(FormError, 'WRONG after typing(.|\n)*price'):
            fill(form, expected_form(**GOOD))
        fake.close()

    @on_hidden_desktop
    def test_needs_exactly_one_order_form(self):
        with self.assertRaisesRegex(FormError, 'not open'):
            OrderForm(process='no-such-program.exe')
        fake, _ = self.open()
        second = FakeOdin()
        with self.assertRaisesRegex(FormError, 'Forms found: 2'):
            OrderForm(process=THIS_PROCESS)
        second.close()
        user32.ShowWindow(fake.controls['price'], 0)
        with self.assertRaisesRegex(FormError, 'Forms found: 0'):
            OrderForm(process=THIS_PROCESS)
        fake.close()
        other = FakeOdin(title='Equity Order Entry')
        with self.assertRaisesRegex(FormError, 'not the "Derivatives'):
            OrderForm(process=THIS_PROCESS)
        other.close()

    @on_hidden_desktop
    def test_only_digits_can_be_typed_and_only_in_two_boxes(self):
        fake, form = self.open()
        for name, text in (('price', '1\r'), ('price', '1\n'), ('price', '-1'), ('price', ''),
                           ('price', '1 '), ('client', '123'), ('strike', '26500')):
            with self.assertRaisesRegex(FormError, 'Refusing to type'):
                form.type_number(name, text)
        self.assertEqual(form.read()['price'], '2.65')
        fake.close()

    def test_comparing_numbers(self):
        self.assertFalse(differences({'price': '1'}, {'price': '1.00'}))
        self.assertFalse(differences({'quantity': '1,300'}, {'quantity': '1300'}))
        self.assertTrue(differences({'price': '10.0'}, {'price': '1.00'}))
        self.assertTrue(differences({'price': ''}, {'price': '1.00'}))
        for shown in ('0', '0.00', ''):  # a market order
            self.assertFalse(differences({'price': shown}, {'price': '0'}))
        for name, shown in (('price', '2.65'), ('price', 'x'), ('quantity', ''), ('strike', '')):
            self.assertTrue(differences({name: shown}, {name: '0'}), name)

    def test_there_is_no_way_to_submit(self):
        source = Path(odin_form.__file__).read_text(encoding='utf-8')
        for word in (str(SUBMIT_ID), 'WM_KEYDOWN', 'WM_COMMAND', 'BM_CLICK', 'SendInput',
                     'keybd_event', 'mouse_event', 'PostMessage', 'VK_RETURN'):
            self.assertNotIn(word, source)


if __name__ == '__main__':
    unittest.main()
