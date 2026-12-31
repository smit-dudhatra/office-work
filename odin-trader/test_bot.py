"""Checks the lines that can be typed into bot.py. Never touches ODIN.

Run:  python -m unittest test_bot -v
"""
import msvcrt
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import bot
import real_order
from odin_form import FormError, NoAnswer

LINE = 'buy nifty 05jan2027 26400 ce 65 1.25'
VALUES = ('BUY', 'NIFTY', '05JAN2027', '26400', 'CE', '65', '1.25')


class BotTest(unittest.TestCase):
    def setUp(self):
        self.printed = []
        for patcher in (mock.patch('builtins.print', lambda *texts, **_: self.printed.append(' '.join(map(str, texts)))),
                        mock.patch.object(bot, 'unlock', side_effect=AssertionError('never the real ODIN')),
                        mock.patch.object(real_order, 'PROCESS', 'no-such-program.exe')):
            patcher.start()
            self.addCleanup(patcher.stop)

    def handle(self, line, testing=False, error=None):
        trader = mock.Mock(testing=testing, busy=threading.RLock())
        trader.order.side_effect = error
        self.assertTrue(bot.handle(trader, line), line)
        return trader

    def test_an_order_line_is_an_order(self):
        for testing in (False, True):
            self.handle(f'  {LINE}  ', testing).order.assert_called_once_with(*VALUES)

    def test_a_line_without_a_price_is_a_market_order(self):
        self.handle(LINE.removesuffix(' 1.25')).order.assert_called_once_with(*VALUES[:6])

    def test_a_test_line_is_never_sent_by_the_real_bot(self):
        self.assertEqual(self.handle(f'test {LINE}').mock_calls, [])
        self.assertIn('REAL orders', self.printed[-1])
        self.handle(f'test {LINE}', testing=True).order.assert_called_once_with(*VALUES)

    def test_ready_only_prepares(self):
        trader = self.handle('ready buy nifty 05jan2027 26400 ce')
        self.assertEqual(trader.mock_calls, [mock.call.prepare(*VALUES[:5])])

    def test_unclear_lines_do_nothing(self):
        for line in ('', '   ', 'buy', LINE + ' 1', LINE.removesuffix(' 65 1.25'), LINE.replace('buy', 'by'), LINE.replace(' ce', ' xe'), 'ready ' + LINE,
                     'checked', 'checked maybe', 'tset ' + LINE, 'real ' + LINE, '65 1.25', 'test', 'test ready ' + LINE):
            self.assertEqual(self.handle(line).mock_calls, [], line)

    def test_a_problem_does_not_end_the_bot(self):
        for error in (FormError('No form'), ValueError('Bad number')):
            self.handle(LINE, error=error)
            self.assertEqual(self.printed[-1], f'STOPPED, nothing was sent. {error}')

    def test_quit(self):
        for line in ('quit', ' EXIT '):
            self.assertFalse(bot.handle(mock.Mock(), line))

    def watch(self, *answers, busy_seconds=0):
        """Run the lock watcher until it has had all these answers. Returns how often it looked."""
        trader, ended = mock.Mock(busy=threading.RLock()), threading.Event()
        left = list(answers)

        def unlock(process):
            self.assertEqual(process, 'no-such-program.exe')
            answer = left.pop(0)
            if not left:
                ended.set()
            if isinstance(answer, Exception):
                raise answer
            return answer

        with mock.patch.object(bot, 'unlock', side_effect=unlock) as look, mock.patch.object(bot, 'LOOK_SECONDS', 0.01):
            watcher = threading.Thread(target=bot.keep_unlocked, args=(trader, ended, 'REAL> '))
            with trader.busy:
                watcher.start()
                time.sleep(busy_seconds)
                self.assertEqual(look.call_count if busy_seconds else 0, 0)  # Not during an order.
            watcher.join(5)
            self.assertFalse(watcher.is_alive())
            return look.call_count

    def test_unlocks_whenever_odin_is_locked(self):
        self.assertEqual(self.watch(False, True, NoAnswer('busy'), False, True, busy_seconds=0.2), 5)
        self.assertEqual(len(self.printed), 2)
        self.assertIn('unlocked it.\nREAL> ', self.printed[0])

    def test_stops_watching_after_a_problem(self):
        self.assertEqual(self.watch(False, FormError('no untried password left'), True), 2)
        self.assertEqual(len(self.printed), 1)
        self.assertIn('no untried password left', self.printed[0])

    def start(self, *arguments, lines=('quit',), admin=1):
        with (mock.patch.object(bot, 'Trader') as trader, mock.patch('builtins.input', side_effect=[*lines]),
              mock.patch.object(real_order.ctypes.windll.shell32, 'IsUserAnAdmin', lambda: admin),
              mock.patch.object(real_order, 'DATA', self.folder), mock.patch.object(bot, 'DATA', self.folder)):
            return bot.main(arguments), trader

    def test_starts_only_with_a_clear_choice(self):
        with tempfile.TemporaryDirectory() as folder:
            self.folder = Path(folder)
            for wrong in ((), ('live',), ('real', 'test')):
                code, trader = self.start(*wrong)
                self.assertEqual((code, trader.call_count), (2, 0), wrong)
            self.assertEqual(self.start('real', admin=0)[1].call_count, 0)
            trader = self.start('real')[1]
            self.assertEqual(trader.call_args, mock.call(self.folder, False))
            self.assertIs(trader.return_value.more_waiting, msvcrt.kbhit)
            scratch, testing = self.start('test')[1].call_args.args
            self.assertTrue(testing)
            self.assertNotEqual(Path(scratch), self.folder)
            self.assertEqual(self.start('real', lines=(LINE, KeyboardInterrupt))[0], 0)
            with mock.patch.object(real_order, 'DATA', self.folder), real_order.only_one():
                code, trader = self.start('real')
                self.assertEqual((code, trader.call_count), (1, 0))
                self.assertIn('already running', self.printed[-1])


if __name__ == '__main__':
    unittest.main()
