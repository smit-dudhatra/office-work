"""Measure how fast ODIN's order form takes a new strike. IT CANNOT SUBMIT: no code here does that.

1. In ODIN, select a NIFTY or BANKNIFTY option in the market watch and press F1 (buy form only).
2. In a terminal opened with "Run as administrator", from the odin-trader folder:

     python odin_timing.py          10 rounds
     python odin_timing.py 50       50 rounds

3. Do not touch the keyboard or mouse until it is finished: Enter in the form places a REAL order.
4. Afterwards, click the form in ODIN and close it with Esc.

Each round picks another strike from the form's own list, waits until ODIN has finished reacting,
types a quantity and a very low price, reads the whole form back, and checks that ODIN leaves it
alone. Anything unexpected stops the test. The result is also saved in data/odin_timing.txt.

Not measured: how long ODIN takes to accept an order, because that needs a real one.
"""
import ctypes
import json
import statistics
import sys
import time
from decimal import Decimal, InvalidOperation
from itertools import cycle, islice

from odin_form import (FIELDS, SETTINGS, FormError, OrderForm, _windows, differences,
                       expected_form, fill, send_message, text_of, user32)

RESULT = SETTINGS.with_name('odin_timing.txt')
PRICES = ('0.05', '0.10')  # Changing every round, so that both boxes are really typed into.
SETTLE_SECONDS = 1.0  # How long to watch for ODIN's own changes after a new strike.
HOLD_SECONDS = 0.5  # How long the filled form must then stay exactly as it is.
STRIKE_TIMEOUT_MS = 5000
TARGET_MS = 500
CB_GETCOUNT, CB_GETLBTEXT, CB_GETLBTEXTLEN, CB_SETCURSEL = 0x0146, 0x0148, 0x0149, 0x014E
WM_COMMAND, CBN_SELCHANGE = 0x0111, 1


def number(text):
    try:
        return Decimal(text.replace(',', ''))
    except InvalidOperation:
        return None


class TimingForm(OrderForm):
    def strikes(self):
        """The strikes in the form's own list, as {position: text}."""
        box, found = self._handles['strike'], {}
        for position in range(self._ask(box, CB_GETCOUNT, 0)):
            length = self._ask(box, CB_GETLBTEXTLEN, position)
            text = ctypes.create_unicode_buffer(length + 1)
            self._ask(box, CB_GETLBTEXT, position, ctypes.cast(text, ctypes.c_void_p))
            if number(text.value.strip()) is not None:
                found[position] = text.value.strip()
        return found

    def choose_strike(self, position):
        """Select a strike, then tell the form, as Windows does when a person picks one."""
        box = self._handles['strike']
        self._ask(box, CB_SETCURSEL, position)
        # This notice is fixed to the strike list, so it cannot press a button.
        send_message(user32.GetParent(box), WM_COMMAND, CBN_SELCHANGE << 16 | FIELDS['strike'], box,
                     STRIKE_TIMEOUT_MS)

    def everything(self):
        """The text of every visible box in the form, to see what ODIN itself changes."""
        window = user32.GetParent(self._handles['price'])
        names = {handle: name for name, handle in self._handles.items()}
        boxes = _windows(lambda visit: user32.EnumChildWindows(window, visit, 0),
                         lambda h: user32.IsWindowVisible(h) and user32.GetParent(h) == window)
        texts = {names.get(h, f'box {user32.GetDlgCtrlID(h)}'): text_of(h) for h in boxes}
        return {'title': text_of(window), **texts}

    @staticmethod
    def _ask(box, message, wparam, lparam=None):
        answer = ctypes.c_ssize_t(send_message(box, message, wparam, lparam)).value
        if answer < 0:
            raise FormError("ODIN's strike list did not accept a request.")
        return answer


def last_change(form, seconds):
    """Watch the form for this long. Return when it last changed, in seconds from the start."""
    started, last, seen = time.perf_counter(), 0.0, form.read()
    while time.perf_counter() - started < seconds:
        now = form.read()
        if now != seen:
            last, seen = time.perf_counter() - started, now
        time.sleep(0.001)
    return last


def one_round(form, position, expected):
    """Return the times in ms for each step, and the names of the boxes ODIN changed itself."""
    before = form.everything()
    started = time.perf_counter()
    form.choose_strike(position)
    choose = time.perf_counter() - started
    settle = last_change(form, SETTLE_SECONDS)
    after = form.everything()
    reacted = sorted(name for name in before.keys() | after.keys()
                     if name != 'strike' and before.get(name) != after.get(name))
    started = time.perf_counter()
    fill(form, expected)
    filled = time.perf_counter() - started
    last_change(form, HOLD_SECONDS)
    wrong = differences(form.read(), expected)
    if wrong:
        raise FormError('ODIN changed the form AFTER it was filled in and checked:\n  '
                        + '\n  '.join(wrong))
    return {'choose': choose * 1000, 'settle': settle * 1000, 'fill': filled * 1000}, reacted


def run(form, client, rounds, say):
    """Run the test and return the list of (times, boxes ODIN changed) for the finished rounds."""
    start = form.read()

    def expected(strike, quantity, price):
        return expected_form('BUY', start['symbol'], start['expiry'], strike, start['option'],
                             quantity, price, client)

    wrong = differences(start, expected(start['strike'], start['quantity'], start['price']))
    if wrong:
        raise FormError('Nothing was changed. The open form is not suitable:\n  '
                        + '\n  '.join(wrong))
    if not start['quantity'].isdigit() or number(start['strike']) is None:
        raise FormError('Nothing was changed. The form has no plain quantity or strike.')
    strikes = form.strikes()
    # Nearest first, because those are the ones that would really be traded.
    nearest = sorted((position for position, text in strikes.items()
                      if number(text) != number(start['strike'])),
                     key=lambda position: abs(number(strikes[position]) - number(start['strike'])))
    say(f'{start["symbol"]} {start["expiry"]} {start["option"]}: {len(strikes)} strikes in the list.')
    if len(nearest) < 2:
        raise FormError("Nothing was changed. The form's strike list has too few strikes to test.")

    lot, results = int(start['quantity']), []
    say(f'{"Round":>5} {"Strike":>10} {"Choose":>9} {"Settle":>9} {"Fill":>9} {"Total":>9}'
        '   ODIN also changed')
    # A low price first: it is safer than the market price, and it shows if ODIN puts in a new one.
    fill(form, expected(start['strike'], str(lot), PRICES[1]))
    try:
        for index, position in enumerate(islice(cycle(nearest), rounds)):
            order = expected(strikes[position], str(lot * (2 - index % 2)), PRICES[index % 2])
            times, reacted = one_round(form, position, order)
            results.append((times, reacted))
            cells = ' '.join(f'{value:6.1f} ms' for value in (*times.values(), sum(times.values())))
            say(f'{index + 1:>5} {strikes[position]:>10} {cells}   {", ".join(reacted) or "nothing"}')
    finally:
        summary(results, rounds, say)
    return results


def summary(results, rounds, say):
    say(f'\nFinished {len(results)} of {rounds} rounds.')
    if not results:
        return
    totals = [sum(times.values()) for times, _ in results]
    for name, values in (*((name, [times[name] for times, _ in results]) for name in results[0][0]),
                         ('total', totals)):
        say(f'  {name:<7} usually {statistics.median(values):6.1f} ms   slowest {max(values):6.1f} ms')
    say(f'  Within {TARGET_MS} ms: {sum(total <= TARGET_MS for total in totals)} of {len(totals)}. '
        'Submitting is NOT included.')
    silent = sum(not reacted for _, reacted in results)
    if silent:
        say(f'WARNING: in {silent} rounds the strike box changed but nothing else did. ODIN may still '
            'have the OLD contract, so these times prove nothing yet.')


def main(arguments):
    if len(arguments) > 1 or (arguments and not (arguments[0].isdigit()
                                                 and 1 <= int(arguments[0]) <= 200)):
        print(__doc__)
        return 2
    if not ctypes.windll.shell32.IsUserAnAdmin():
        print('Open a terminal with "Run as administrator" first. Nothing was changed.')
        return 1
    lines, code = [], 0

    def say(text):
        print(text, flush=True)
        lines.append(text)

    say(f'ODIN order form timing, {time.strftime("%Y-%m-%d %H:%M:%S")}')
    try:
        if not SETTINGS.exists():
            raise FormError(f'Create {SETTINGS} with your client code: {{"client": "..."}}')
        client = json.loads(SETTINGS.read_text(encoding='utf-8'))['client']
        run(TimingForm(), client, int(arguments[0]) if arguments else 10, say)
    except FormError as error:
        say(f'STOPPED. {error}')
        code = 1
    print('NOTHING WAS SUBMITTED. If the form is open, close it with Esc. Enter places a REAL order.')
    if SETTINGS.parent.exists():
        RESULT.write_text('\n'.join(lines) + '\n', encoding='utf-8')
        print(f'Saved in {RESULT}')
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
