"""Checks odin_watch.py against a fake market watch on an invisible desktop. Never touches ODIN.

Run:  python -m unittest test_odin_watch -v
"""
import ctypes
import threading
import unittest
from ctypes import wintypes
from pathlib import Path
from unittest import mock

import odin_watch
import test_odin_form as fakes
from odin_form import FormError, user32
from odin_watch import ListItem, MarketWatch, matching_rows, open_form

CONTRACT = ('NIFTY', '05JAN2027', '26400', 'CE')
NAMES = ['Exchange', 'Symbol', 'Expiry Date', 'Strike Price', 'Opt Type', 'LTP', 'Volume']
ROWS = [['NSE', 'NIFTY', '05JAN2027', '26500.00', 'CE', '2.10', '26400'],
        ['NSE', 'NIFTY', '05JAN2027', '26400.00', 'PE', '1300.00', '65'],
        ['NSE', 'NIFTY', '05JAN2027', '26400.00', 'CE', '2.45', '1,300'],
        ['NSE', 'NIFTY', '12JAN2027', '26400.00', 'CE', '9.45', '130'],
        ['NSE', 'BANKNIFTY', '05JAN2027', '26400.00', 'CE', '9.45', '130']]


class FakeWatch:
    """A fake ODIN with a real Windows list. F1 and F2 open the form for the selected row."""

    def __init__(self, rows=ROWS, reacts=True, wrong=None):
        self.rows, self.reacts, self.wrong = rows, reacts, wrong or {}
        self.keys, self.ready, self.done = [], threading.Event(), threading.Event()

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
        ctypes.WinDLL('comctl32').InitCommonControls()
        window, child = fakes.FakeOdin._window, fakes.WS_VISIBLE | fakes.WS_CHILD
        main = window('#32770', 'ODIN Client Ver', fakes.WS_VISIBLE, None, 0)
        frame = window('#32770', '5 JANUARY  - Market Watch', child, main, 65280)
        self.list = window('SysListView32', '', child | 0x0001, frame, 59648)
        for number, name in enumerate(NAMES):
            column = (ctypes.c_uint * 1)(0x0006)
            buffer = ctypes.create_string_buffer(64)
            ctypes.memmove(buffer, column, 4)
            ctypes.c_int.from_buffer(buffer, 8).value = 80
            text = ctypes.c_wchar_p(name)
            ctypes.c_void_p.from_buffer(buffer, 16).value = ctypes.cast(text, ctypes.c_void_p).value
            user32.SendMessageW(self.list, 0x1061, number, buffer)  # LVM_INSERTCOLUMNW
        for row, cells in enumerate(self.rows):
            for number, cell in enumerate(cells):
                text = ctypes.c_wchar_p(cell)
                item = ListItem(mask=1, row=row, column=number, text=ctypes.cast(text, ctypes.c_void_p))
                user32.SendMessageW(self.list, 0x1074 if number else 0x104D, 0 if not number else row,
                                    ctypes.byref(item))
        self.ready.set()
        message = wintypes.MSG()
        while not self.done.wait(0.002):
            while user32.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                if message.message == 0x0100 and message.hWnd == self.list:
                    self.keys.append(message.wParam)
                    if self.reacts:
                        self._open(main, message.wParam)
                else:
                    user32.DispatchMessageW(ctypes.byref(message))
        user32.DestroyWindow(main)

    def _open(self, main, key):
        row = self.rows[user32.SendMessageW(self.list, 0x100C, 0xFFFFFFFFFFFFFFFF, 2)]
        fakes.FakeOdin(main=main, **{'side': 'BUY' if key == 0x70 else 'SELL', 'symbol': row[1],
                                     'expiry': row[2], 'strike': row[3], 'option': row[4], **self.wrong})


user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p]
user32.PeekMessageW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]


@mock.patch.object(odin_watch, 'OPEN_SECONDS', 3)
class WatchTest(unittest.TestCase):
    def open(self, side='BUY', contract=CONTRACT, client='TEST1'):
        return open_form(side, *contract, client, process=fakes.THIS_PROCESS)

    @fakes.on_hidden_desktop
    def test_reads_the_list_and_opens_the_right_form(self):
        with FakeWatch() as fake:
            self.assertEqual(MarketWatch(fakes.THIS_PROCESS).read(), (NAMES, ROWS))
            fields = self.open().read()
            self.assertEqual((fields['side'], fields['strike'], fields['option']), ('BUY', '26400.00', 'CE'))
            self.assertEqual(fake.keys, [0x70])
            with self.assertRaisesRegex(FormError, 'already open'):
                self.open()
            self.assertEqual(fake.keys, [0x70])

    @fakes.on_hidden_desktop
    def test_sell_uses_f2(self):
        with FakeWatch() as fake:
            self.assertEqual(self.open('SELL').read()['side'], 'SELL')
            self.assertEqual(fake.keys, [0x71])

    @fakes.on_hidden_desktop
    def test_missing_or_double_contract_presses_nothing(self):
        for rows, count in ((ROWS[:2], 0), (ROWS + [ROWS[2]], 2), ([], 0)):
            with self.subTest(count=count), FakeWatch(rows) as fake:
                with self.assertRaisesRegex(FormError, f'{count} times'):
                    self.open()
                self.assertEqual(fake.keys, [])

    @fakes.on_hidden_desktop
    def test_wrong_or_missing_form_is_noticed(self):
        for options, words in ((dict(wrong={'strike': '26450.00'}), 'strike'),
                               (dict(wrong={'client': 'OTHER'}), 'client'),
                               (dict(reacts=False), 'Forms found: 0')):
            with self.subTest(words), FakeWatch(**options):
                with self.assertRaisesRegex(FormError, f'did not open(.|\n)*{words}'):
                    self.open()

    def test_other_ways_a_market_watch_can_name_a_contract(self):
        for cell in ('NIFTY05JAN2726400CE', 'NIFTY 05JAN2027 26400 CE', 'NIFTY-05-Jan-2027-26400.00-CE'):
            self.assertEqual(matching_rows(['Scrip', 'LTP'], [[cell, '2']], *CONTRACT), [0], cell)
        for cell in ('NIFTY05JAN27126400CE', 'BANKNIFTY05JAN2726400CE', 'NIFTY05JAN2726400PE'):
            self.assertEqual(matching_rows(['Scrip', 'LTP'], [[cell, '2']], *CONTRACT), [], cell)

    def test_there_is_no_way_to_submit(self):
        source = Path(odin_watch.__file__).read_text(encoding='utf-8')
        for word in ('18265', 'WM_COMMAND', 'BM_CLICK', 'SendInput', '0x0D', 'real_order'):
            self.assertNotIn(word, source)


if __name__ == '__main__':
    unittest.main()
