"""Send ONE REAL ORDER, with REAL MONEY, through ODIN's open order form.

1. In ODIN, select the contract in the market watch and press F1 (buy) or F2 (sell).
2. From a terminal opened with "Run as administrator":

     python D:\\office-work\\odin-trader\\real_order.py BUY NIFTY 05JAN2027 26400 CE 65 1.00

   This checks your limits (limits.json) against live prices, fills in the form, reads every field
   back, and clicks Submit ONCE. If anything is not as expected, it stops without submitting.
   If ODIN asks "Price is not in range of LTP Based Price Band. Do you want to Submit?", it clicks
   Yes, but only for a buy below the range or a sell above it.
3. Look at the order in ODIN with F3. The program cannot read the order book yet, so it does not
   notice when an order is rejected or filled.
   If ODIN shows any other message, the program answers nothing and refuses to send another order
   until you have dealt with the message, checked F3, and told it what you saw:

     python D:\\office-work\\odin-trader\\real_order.py checked placed      (waiting in the market)
     python D:\\office-work\\odin-trader\\real_order.py checked filled
     python D:\\office-work\\odin-trader\\real_order.py checked rejected    (or not there at all)

To change or cancel an order, use ODIN itself. The log is data/real/orders-<date>.jsonl.
The daily loss limit does NOT protect real orders yet, because fills are not read from ODIN.
"""
import ctypes
import json
import msvcrt
import re
import sys
import time
from ctypes import wintypes
from decimal import Decimal
from pathlib import Path

from core import BUY, Engine, Limits, Order, now_ist, rupees, to_paise
from odin_form import (PROCESS, SETTINGS, FormError, OrderForm, expected_form, fill, main_windows,
                       text_of, user32, visible_parts)

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data' / 'real'
SUBMIT_ID = 18265
WM_COMMAND = 0x0111  # with a button's ID: "this button was clicked"
WAIT_SECONDS = 45
PRICE_QUESTION = re.compile(r'Price specified is (lesser|greater) than [\d.,]+, Price is not in '
                            r'range of LTP Based Price Band\.\s*Do you want to Submit\?')
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


def click(button):
    """Tell a button's own window that it was clicked. Returns False if that was not delivered."""
    return user32.PostMessageW(user32.GetParent(button), WM_COMMAND, user32.GetDlgCtrlID(button),
                               button)


def blocked_by_message(process):
    """True while ODIN waits for an answer: a message box disables the main window behind it."""
    return any(not user32.IsWindowEnabled(window) for window in main_windows(process))


class RealForm(OrderForm):
    def submit(self):
        """Click Submit once. Raises FormError only if the click was certainly not delivered."""
        button = self._controls.get(SUBMIT_ID)
        if not button or text_of(button).replace('&', '') != 'Submit':
            raise FormError('The Submit button was not found.')
        if not user32.IsWindowEnabled(button):
            raise FormError('The Submit button is disabled.')
        if not click(button):
            raise FormError('ODIN did not take the click. Is this terminal running as administrator?')


class OdinSender:
    """Puts an order into ODIN's open form and submits it once.

    'placed' means ODIN raised no objection. Whether the exchange took it is only visible in F3.
    """
    forgets_on_restart = False

    def __init__(self, prices, client, process=PROCESS, watch_seconds=3):
        self.prices, self.client, self.process = prices, client, process
        self.watch_seconds = watch_seconds

    def send(self, order):
        try:
            words = self.prices.contract(order.symbol).label.split()
            if len(words) != 6:
                raise FormError('Only options are supported so far.')
            name, day, month, year, strike, option = words
            expected = expected_form(order.side, name, day + month + year, strike, option,
                                     str(order.quantity), f'{Decimal(order.price) / 100:.2f}',
                                     self.client)
            if blocked_by_message(self.process):
                raise FormError('ODIN is showing a message. Answer it first.')
            windows = main_windows(self.process)
            form = RealForm(self.process)
            fill(form, expected)
            form.submit()
        except FormError as error:
            return 'rejected', f'NOT SENT. {error}'
        # From here on the order may be live, whatever happens next.
        return self._watch(order, windows)

    def fill_price(self, order, quote):
        return None  # Only ODIN knows. The user reports it with "checked filled".

    def _watch(self, order, windows_before):
        """Answer the known price question once. Anything else that opens makes the order unsure."""
        answered = ''
        end = time.monotonic() + self.watch_seconds
        while time.monotonic() < end:
            # Windows itself can add textless overlay windows to a program. Those are not messages.
            popups = [w for w in main_windows(self.process)
                      if w not in windows_before and any(self._texts(w))]
            if popups:
                time.sleep(0.1)  # Let the message box finish drawing before reading it.
                texts = [' | '.join(filter(None, self._texts(popup))) for popup in popups]
                yes = self._yes_button(popups[0], order) if len(popups) == 1 else None
                if answered or not yes:
                    return 'unsure', (f'Submitted. {answered}ODIN shows a message that was NOT '
                                      f'answered: {" || ".join(texts)}')
                if not click(yes) or not self._closes(popups[0]):
                    return 'unsure', f'Submitted. Clicking Yes did not work on: {texts[0]}'
                answered = 'Yes was clicked on the price range question. '
                end = time.monotonic() + self.watch_seconds
            time.sleep(0.05)
        if blocked_by_message(self.process):
            return 'unsure', f'Submitted. {answered}ODIN is waiting for something.'
        return 'placed', f'Submitted. {answered}ODIN showed no other message.'

    @staticmethod
    def _texts(popup):
        return [text_of(popup), *(text_of(part) for part in visible_parts(popup)[:8])]

    @staticmethod
    def _yes_button(popup, order):
        """The Yes button, if this is the price question in the direction that cannot overpay."""
        parts = {text_of(part).replace('&', ''): part for part in visible_parts(popup)}
        questions = [match for match in map(PRICE_QUESTION.fullmatch, parts) if match]
        harmless = 'lesser' if order.side == BUY else 'greater'
        if len(questions) == 1 and questions[0][1] == harmless:
            return parts.get('Yes')
        return None

    def _closes(self, popup):
        end = time.monotonic() + self.watch_seconds
        while popup in main_windows(self.process):
            if time.monotonic() > end:
                return False
            time.sleep(0.05)
        return True


def find_contract(prices, symbol, expiry, strike, option):
    label = f'{symbol} {expiry[:2]} {expiry[2:5]} {expiry[5:]} {strike} {option}'
    for contract in prices.search(label, (symbol,)):
        if contract.label == label:
            return contract
    raise FormError(f'{label} is not a known contract.')


def wait_for(condition, prices, seconds):
    end = time.monotonic() + seconds
    while not condition():
        if prices.failed or time.monotonic() > end:
            raise FormError(f'No live prices: {prices.status}')
        time.sleep(0.1)


def send_order(side, symbol, expiry, strike, option, quantity, price):
    from prices import AngelPrices
    client = json.loads(SETTINGS.read_text(encoding='utf-8'))['client']
    prices = AngelPrices()
    engine = Engine(Limits.load(HERE / 'limits.json'), prices, OdinSender(prices, client), DATA)
    if engine.stop_reason:
        raise FormError(f'{engine.stop_reason}\nCheck the last order with F3 in ODIN, then run: '
                        'real_order.py checked placed, filled or rejected')
    OrderForm()  # Fail early if no form is open.
    print('Getting live prices...', flush=True)
    prices.start()
    try:
        wait_for(prices.ready.is_set, prices, WAIT_SECONDS)
        contract = find_contract(prices, symbol, expiry, strike, option)
        held = [position.symbol for position in engine.positions().values() if position.net]
        for watched in {contract.symbol, *held}:
            prices.watch(watched)
            wait_for(lambda: prices.quote(watched), prices, 10)
        print(f'{contract.label}: last price {rupees(prices.quote(contract.symbol).ltp)}')
        order = engine.submit(Order(contract.symbol, side, int(quantity), to_paise(price),
                                    source='real'))
        if order.status == 'waiting':
            engine.step()
    finally:
        prices.close()
    print(f'{now_ist():%H:%M:%S} {side} {quantity} {contract.label} at {rupees(order.price)}')
    if order.status == 'unsure':
        print(f'{order.reason}\nLOCKED. Deal with the message in ODIN, check F3, then run: '
              'real_order.py checked placed, filled or rejected')
        return 1
    if order.status == 'placed':
        print(f'{order.reason}\nLook at F3 in ODIN: the exchange can still reject the order.')
        return 0
    print(f'{order.status.upper()}: {order.reason}')
    return 1


def record_check(status):
    engine = Engine(Limits.load(HERE / 'limits.json'), None, OdinSender(None, ''), DATA)
    unsure = [order for order in engine.orders.values() if order.status == 'unsure']
    if not unsure:
        print('There is no order waiting to be checked today.')
        return 1
    for order in unsure:
        engine.resolve(order.id, status)
        print(f'{order.side} {order.quantity} {order.label} at {rupees(order.price)}: {status}')
    engine.resume()
    print('The next order is allowed again.')
    return 0


def main(arguments):
    values = [value.upper() for value in arguments]
    checking = len(values) == 2 and values[0] == 'CHECKED' and values[1] in ('PLACED', 'FILLED', 'REJECTED')
    ordering = len(values) == 7 and values[0] in ('BUY', 'SELL') and values[4] in ('CE', 'PE')
    if not checking and not ordering:
        print(__doc__)
        return 2
    if ordering and not ctypes.windll.shell32.IsUserAnAdmin():
        print('Open a terminal with "Run as administrator" first. Nothing was sent.')
        return 1
    DATA.mkdir(parents=True, exist_ok=True)
    with (DATA / 'real.lock').open('w') as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            print('Another real order is being handled right now. Nothing was sent.')
            return 1
        try:
            return record_check(values[1].lower()) if checking else send_order(*values)
        except (FormError, ValueError) as error:
            print(f'STOPPED, nothing was sent. {error}')
            return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
