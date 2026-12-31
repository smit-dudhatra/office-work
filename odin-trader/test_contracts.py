"""Checks contracts.py with a made-up contract list. Needs no internet.

Run:  python -m unittest test_contracts -v
"""
import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

import contracts
from core import Contract, now_ist
from odin_form import FormError

OPTION = Contract('NIFTY05JAN2726400CE', 'NIFTY 05 JAN 2027 26400 CE', 'NIFTY', 'NFO', '44203', 65, 5)
FULL = [OPTION, Contract('NIFTY28JAN27FUT', 'NIFTY 28 JAN 2027 FUT', 'NIFTY', 'NFO', '7', 65, 10),
        Contract('SBIN05JAN27800CE', 'SBIN 05 JAN 2027 800 CE', 'SBIN', 'NFO', '8', 750, 5)]


class ContractsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = Path(folder.name) / 'options.json'
        for patcher in (mock.patch.object(contracts, '_load_full_list', return_value={c.symbol: c for c in FULL}),
                        mock.patch('builtins.print')):
            self.addCleanup(patcher.stop)
            self.full = patcher.start() if not hasattr(self, 'full') else (patcher.start(), self.full)[1]

    def find(self, strike='26400'):
        return contracts.find_option(contracts.todays_options(self.cache), 'NIFTY', '05JAN2027', strike, 'CE')

    def test_the_slow_list_is_loaded_once_a_day(self):
        self.assertEqual([self.find(), self.find()], [OPTION, OPTION])
        self.assertEqual(self.full.call_count, 1)
        self.assertEqual(list(contracts.todays_options(self.cache)), [OPTION.label])  # only index options
        with mock.patch.object(contracts, 'now_ist', lambda: now_ist() + timedelta(days=1)):
            self.assertEqual(self.find(), OPTION)
        self.assertEqual(self.full.call_count, 2)

    def test_a_damaged_file_is_made_again(self):
        for number, content in enumerate(('', '{', '[]', json.dumps({'day': str(now_ist().date())}),
                                          json.dumps({'day': str(now_ist().date()), 'options': [{'label': 'x'}]})), 1):
            self.cache.write_text(content, encoding='utf-8')
            self.assertEqual(self.find(), OPTION, content)
            self.assertEqual(self.full.call_count, number)

    def test_unknown_contract_or_no_internet_is_a_clear_error(self):
        with self.assertRaisesRegex(FormError, '99999 CE is not a known contract'):
            self.find('99999')
        self.cache.unlink()
        for error in (RuntimeError('x'), ConnectionError('x')):
            self.full.side_effect = error
            with self.assertRaisesRegex(FormError, 'could not be loaded'):
                self.find()


if __name__ == '__main__':
    unittest.main()
