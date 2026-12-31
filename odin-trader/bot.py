"""Keep the order program running, so that an order goes out as fast as possible.

From a terminal opened with "Run as administrator", in the odin-trader folder:

     python bot.py test       does everything except clicking Submit
     python bot.py real       sends REAL orders with REAL MONEY

Then type a line and press Enter. The up arrow brings back earlier lines.

     ready BUY NIFTY 05JAN2027 26400 CE        open the form in advance (optional)
     BUY NIFTY 05JAN2027 26400 CE 65 1.25      the order, at exactly this price
     BUY NIFTY 05JAN2027 26400 CE 65           without a price: a MARKET ORDER, at ANY price
     checked placed                            after an order that was unsure: what you saw in F3
                                               (placed, filled or rejected)
     quit

You can paste several orders at once. They go out one after another, and the bot does NOT check that
the one before was filled. Market orders follow each other the fastest: after an order with a price,
the bot first watches ODIN for 3 seconds.

After a real order, a new form for the same contract opens by itself, unless another line is already
waiting. While a form is open, Enter in ODIN places a REAL order. See real_order.py for what is
checked before an order.

While the bot runs, it KEEPS ODIN UNLOCKED: when ODIN locks itself, or you lock it, the bot unlocks
it within seconds. To keep ODIN locked, for example during a break, type quit first.
"""
import msvcrt
import sys
import tempfile
import threading

import real_order
from odin_form import FormError, NoAnswer
from real_order import DATA, Trader, is_administrator, only_one, parse, record_check, unlock

LOOK_SECONDS = 2


def keep_unlocked(trader, ended, prompt):
    """Unlock ODIN whenever it locks, until `ended` is set. Gives up after the first problem."""
    while not ended.wait(LOOK_SECONDS):
        with trader.busy:  # Never in the middle of an order.
            try:
                if unlock(real_order.PROCESS):
                    print(f'\nODIN was locked. The saved password unlocked it.\n{prompt}', end='', flush=True)
            except NoAnswer:
                pass  # ODIN is busy. Look again later.
            except FormError as error:
                print(f'\n{error}\nThe bot stops watching the lock until you restart it.\n{prompt}',
                      end='', flush=True)
                return


def handle(trader, line):
    """Carry out one typed line. Returns False if the program must end."""
    words = line.split()
    if [word.lower() for word in words] in (['quit'], ['exit']):
        return False
    if not words:
        return True
    kind, values = parse(words)
    try:
        with trader.busy:
            if kind == 'ready':
                trader.prepare(*values)
            elif kind == 'checked':
                record_check(trader.engine, values[0].lower())
            elif kind == 'order' or (kind == 'test' and trader.testing):
                trader.order(*values)
            elif kind == 'test':
                print('Nothing was done. This bot sends REAL orders. For a test: python bot.py test')
            else:
                print('Nothing was done. Example: BUY NIFTY 05JAN2027 26400 CE 65 1.25')
    except (FormError, ValueError) as error:
        print(f'STOPPED, nothing was sent. {error}')
    return True


def main(arguments):
    mode = arguments[0].lower() if len(arguments) == 1 else ''
    if mode not in ('real', 'test'):
        print(__doc__)
        return 2
    if not is_administrator():
        return 1
    testing = mode == 'test'
    try:
        with only_one(), tempfile.TemporaryDirectory() as scratch:
            trader = Trader(scratch if testing else DATA, testing)
            trader.more_waiting = msvcrt.kbhit
            print('TEST: nothing will be sent.' if testing else 'REAL ORDERS WITH REAL MONEY.',
                  'Type an order, or quit.')
            ended, prompt = threading.Event(), f'{mode.upper()}> '
            watcher = threading.Thread(target=keep_unlocked, args=(trader, ended, prompt), daemon=True)
            watcher.start()
            try:
                while handle(trader, input(f'\n{prompt}')):
                    pass
            finally:
                ended.set()
                watcher.join(15)  # It may be typing the password right now.
    except (FormError, ValueError) as error:
        print(f'STOPPED. {error}')
        return 1
    except (EOFError, KeyboardInterrupt):
        print('\nThe bot was closed. If an order was just being sent, check it with F3 in ODIN.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
