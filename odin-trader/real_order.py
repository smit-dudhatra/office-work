"""Send ONE REAL ORDER, with REAL MONEY, through ODIN's order form.

1. In ODIN, show one market watch that contains an option of the same index. Any strike will do.
   Click on that option once if it is not near the top.
2. From a terminal opened with "Run as administrator", in the odin-trader folder:

     python real_order.py ready BUY NIFTY 05JAN2027 26400 CE            open the form in advance
     python real_order.py test BUY NIFTY 05JAN2027 26400 CE 65 1.00     everything except Submit
     python real_order.py BUY NIFTY 05JAN2027 26400 CE 65 1.00          the REAL order
     python real_order.py BUY NIFTY 05JAN2027 26400 CE 65               the same as a MARKET ORDER

   For the fastest orders use bot.py, which takes the same lines but stays running.

   With a price, exactly that price is used. Without one (or with 0) the bot types 0. You use that
   as a market order, which can fill at ANY price: your price limit cannot protect it. Only the
   quantity and the order value are limited, the value worked out from the last price.
   After an order with a price the bot watches ODIN for 3 seconds, in case it shows a message. After a
   market order it does not wait, so the next order can follow at once.

   "ready" is optional. After it, an order for the same contract and side is fast, because only
   quantity and price are left to type. While a form is open, Enter in ODIN places a REAL order.

   An order shows the contract in Market Picture, opens the form (see odin_watch.py), checks your
   limits (limits.json) against the price in Market Picture, types quantity and price, reads every
   field back twice and clicks Submit ONCE. Then it opens a new form for the same contract, for the
   next order. If anything is not as expected, it stops without submitting. Do not use the keyboard
   or mouse in ODIN meanwhile.
   If ODIN asks "Price is not in range of LTP Based Price Band. Do you want to Submit?", it clicks
   Yes, but only for a buy below the range or a sell above it, and never for a market order.
   If ODIN shows "Enter password to resume trading", it first types your password from
   data/odin.json, which is not in git: {"client": "...", "passwords": ["...", "..."]}
   They are tried in that order, each at most once. A wrong one moves to "tried passwords" and is
   not used again until you move it back yourself. If none works, nothing is sent.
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
import tempfile
import threading
import time
from contextlib import contextmanager
from ctypes import wintypes
from decimal import Decimal
from pathlib import Path

from contracts import find_option, todays_options
from core import BUY, MARKET, Engine, Limits, Order, now_ist, rupees, to_paise
from odin_form import (EM_SETSEL, PROCESS, SETTINGS, TYPED, WM_CHAR, FormError, OrderForm, differences,
                       expected_form, fill, is_password_box, main_windows, readable_parts,
                       send_message, text_of, texts_of, user32, visible_parts)
from odin_watch import Odin, open_form, show_contract

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data' / 'real'
SUBMIT_ID = 18265
WM_COMMAND = 0x0111  # with a button's ID: "this button was clicked"
WM_GETTEXTLENGTH, WM_KEYDOWN, VK_RETURN = 0x000E, 0x0100, 0x0D
WAIT_SECONDS = 45
LOCK_TEXT = 'Enter password to resume trading'
PASSWORD_ID = 2878
UNLOCK_SECONDS = 5  # How long ODIN gets to accept a password.
USABLE_SECONDS = 0.5  # How long ODIN must then stay open before the password counts as right.
SAME_PRICE_SECONDS = 0.3  # The engine asks for the price several times for one order.
MARKET_WATCH_SECONDS = 0.05  # After a market order: only long enough for ODIN to take the click.
RECHECK_SECONDS = 0.2  # ODIN could still change the filled form. It is read again after this long.
KINDS, TYPES = ('BUY', 'SELL'), ('CE', 'PE')
TEST_PASSED = 'TEST ONLY. Every field is right. Submit was NOT clicked.'
SHOWN = {'side': 'Buy/Sell', 'symbol': 'Symbol', 'expiry': 'Expiry Date', 'strike': 'Strike Price',
         'option': 'Opt.Type', 'quantity': 'Total Qty', 'price': 'Price', 'product': 'Product Type'}
PRICE_QUESTION = re.compile(r'Price specified is (lesser|greater) than [\d.,]+, Price is not in '
                            r'range of LTP Based Price Band\.\s*Do you want to Submit\?')
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


def at(order):
    """The price of an order in words."""
    if order.price != MARKET:
        return f'at {rupees(order.price)}'
    return 'at MARKET PRICE' + (f' (last price {rupees(order.last_price)})' if order.last_price else '')


def click(button):
    """Tell a button's own window that it was clicked. Returns False if that was not delivered."""
    return user32.PostMessageW(user32.GetParent(button), WM_COMMAND, user32.GetDlgCtrlID(button),
                               button)


def blocked_by_message(process):
    """True while ODIN waits for an answer: a message box disables the main window behind it."""
    return any(not user32.IsWindowEnabled(window) for window in main_windows(process))


def lock_screen(process):
    """ODIN's "Enter password to resume trading" screen as (window, password box), or None.

    Only this screen is recognised. Any other password question, like the morning login, is yours.
    """
    for window in main_windows(process):
        boxes = [part for part in visible_parts(window)
                 if user32.GetDlgCtrlID(part) == PASSWORD_ID and is_password_box(part)]
        if len(boxes) == 1 and any(text.startswith(LOCK_TEXT) for text in texts_of(window)):
            return window, boxes[0]
    return None


def load_passwords(settings):
    """Return everything in the settings file, the usable passwords, and the ones already tried."""
    try:
        saved = json.loads(settings.read_text(encoding='utf-8'))
        lists = saved.get('passwords', []), saved.get('tried passwords', [])
    except (OSError, ValueError, AttributeError):
        raise FormError(f'ODIN is locked, and {settings} cannot be read.') from None
    if not all(isinstance(each, list) and all(isinstance(text, str) and text and text.isprintable()
                                              for text in each) for each in lists):
        raise FormError(f'ODIN is locked, and the passwords in {settings} are not lists of texts.')
    return saved, *lists


def save_passwords(settings, saved, passwords, tried):
    new = settings.with_suffix('.new')
    try:
        new.write_text(json.dumps({**saved, 'passwords': passwords, 'tried passwords': tried},
                                  indent=2) + '\n', encoding='utf-8')
        new.replace(settings)
    except OSError:
        raise FormError(f'ODIN was locked, and {settings} could not be saved.') from None


def type_into(box, text):
    """Replace the text of a box. The characters go to this box only, whatever is in front."""
    send_message(box, EM_SETSEL, 0, -1)
    for character in text:
        send_message(box, WM_CHAR, ord(character), 1)


def unlocks(process, window):
    """True once the lock screen is gone and ODIN has stayed usable for a moment."""
    end, since = time.monotonic() + UNLOCK_SECONDS, None
    while time.monotonic() < end:
        windows = main_windows(process)
        if not windows or window in windows or not all(map(user32.IsWindowEnabled, windows)):
            since = None
        elif since is None:
            since = time.monotonic()
        elif time.monotonic() - since >= USABLE_SECONDS:
            return True
        time.sleep(0.05)
    return False


def unlock(process=PROCESS, settings=SETTINGS):
    """If ODIN is locked, unlock it with the saved passwords. Returns False if it was not locked.

    A password is set aside BEFORE it is used, and put back only if it worked. So a wrong one is never
    used twice, not even by the next order: too many wrong tries could block your ODIN login.
    """
    screen = lock_screen(process)
    if not screen:
        return False
    while screen:
        window, box = screen
        saved, passwords, tried = load_passwords(settings)
        if not passwords:
            raise FormError('ODIN is locked and there is no untried password left. Unlock ODIN '
                            f'yourself, then put the right one under "passwords" in {settings}')
        password, others = passwords[0], passwords[1:]
        before = main_windows(process)
        type_into(box, password)
        if send_message(box, WM_GETTEXTLENGTH, 0, None) != len(password):
            raise FormError('ODIN is locked and its password box did not take the password.')
        save_passwords(settings, saved, others, [*tried, password])
        if not user32.PostMessageW(box, WM_KEYDOWN, VK_RETURN, 1 | 0x1C << 16):
            raise FormError('ODIN is locked and did not take the Enter key.')
        if unlocks(process, window):
            save_passwords(settings, saved, passwords, tried)
            return True
        screen = lock_screen(process)
        messages = [' | '.join(filter(None, texts_of(other))) for other in main_windows(process)
                    if other not in before and not (screen and other == screen[0])]
        if any(messages):
            raise FormError('ODIN did not unlock, and shows a message that was NOT answered: '
                            + ' || '.join(filter(None, messages)))
        # ODIN says nothing about a wrong password, so "still locked" means wrong: on to the next one.
        if screen and send_message(screen[1], WM_GETTEXTLENGTH, 0, None):
            type_into(screen[1], '\b')  # Do not leave the password behind in the box.
    raise FormError('ODIN did not unlock. Look at what it shows.')


class RealForm(OrderForm):
    def submit(self):
        """Click Submit once. Raises FormError only if the click was certainly not delivered."""
        # Looked up now, because ODIN may still have been drawing the form when it was first read.
        buttons = [part for part in visible_parts(user32.GetParent(self._handles['price']))
                   if user32.GetDlgCtrlID(part) == SUBMIT_ID]
        if len(buttons) != 1 or text_of(buttons[0]).replace('&', '') != 'Submit':
            raise FormError('The Submit button was not found.')
        button = buttons[0]
        if not user32.IsWindowEnabled(button):
            raise FormError('The Submit button is disabled.')
        if not click(button):
            raise FormError('ODIN did not take the click. Is this terminal running as administrator?')


class OdinSender:
    """Opens ODIN's order form for an order, fills it in and submits it once.

    With submit=False it does everything except clicking Submit.
    'placed' means ODIN raised no objection. Whether the exchange took it is only visible in F3.
    """
    forgets_on_restart = False
    takes_market_orders = True

    def __init__(self, prices, client, process=PROCESS, watch_seconds=3, settings=SETTINGS,
                 submit=True, say=lambda text: None):
        self.prices, self.client, self.process = prices, client, process
        self.watch_seconds, self.settings = watch_seconds, settings
        self.submit, self.say, self._odin = submit, say, None
        self.prepared = None  # (contract symbol, side) if the open form was checked a moment ago

    @property
    def odin(self):
        if not self._odin or not self._odin.is_open():
            self._odin = Odin(self.process)
        return self._odin

    def send(self, order):
        try:
            contract = self.prices.contract(order.symbol)
            words = contract.label.split()
            if len(words) != 6:
                raise FormError('Only options are supported so far.')
            name, day, month, year, strike, option = words
            expected = expected_form(order.side, name, day + month + year, strike, option,
                                     str(order.quantity), '0' if order.price == MARKET else
                                     f'{Decimal(order.price) / 100:.2f}', self.client)
            if blocked_by_message(self.process) and not unlock(self.process, self.settings):
                raise FormError('ODIN is showing a message. Answer it first.')
            form, prepared, self.prepared = self.odin.form, self.prepared, None
            if prepared != (order.symbol, order.side) or not form or not form.is_open():
                picture = show_contract(self.odin, name, day + month + year, strike, option,
                                        contract.token, self.say)
                form = open_form(self.odin, picture, order.side, expected, self.say, RealForm)
            windows = main_windows(self.process)
            fill(form, expected)
            time.sleep(RECHECK_SECONDS)
            shown = form.read()
            wrong = differences(shown, expected)
            if wrong:
                raise FormError('ODIN changed the form after it was filled in:\n  ' + '\n  '.join(wrong))
            if self.submit:
                form.submit()
            self.say('Everything was right, and Submit was clicked.' if self.submit else
                     'Everything is right. A real order would be submitted now.')
            for field, title in SHOWN.items():  # Only now, because printing takes time too.
                self.say(f'  {title:<13} {shown[field] or "(empty)":<13} OK')
            if not self.submit:
                return 'rejected', TEST_PASSED
        except FormError as error:
            return 'rejected', f'NOT SENT. {error}'
        # From here on the order may be live, whatever happens next.
        result, reason = self._watch(order, windows)
        if result == 'placed':
            reason += self._close_form()
            if blocked_by_message(self.process):  # It opened while the form was being closed.
                return 'unsure', f'Submitted. {self._open_message(windows)}'
        return result, reason

    def fill_price(self, order, quote):
        return None  # Only ODIN knows. The user reports it with "checked filled".

    def _close_form(self):
        """ODIN leaves the form open after an order. Close it, so that nothing old is ever reused."""
        try:
            self.odin.close_order_form()
            return ''
        except FormError as error:
            return f' The form is still open, close it with Esc ({error})'

    def _watch(self, order, windows_before):
        """Answer the known price question once. Anything else that opens makes the order unsure."""
        answered = ''
        end = time.monotonic() + (MARKET_WATCH_SECONDS if order.price == MARKET else self.watch_seconds)
        while time.monotonic() < end:
            # Windows itself can add textless overlay windows to a program. Those are not messages.
            popups = [w for w in main_windows(self.process)
                      if w not in windows_before and any(texts_of(w))]
            if popups:
                time.sleep(0.1)  # Let the message box finish drawing before reading it.
                texts = [' | '.join(filter(None, texts_of(popup))) for popup in popups]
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
            return 'unsure', f'Submitted. {answered}{self._open_message(windows_before)}'
        return 'placed', f'Submitted. {answered}ODIN showed no other message.'

    def _open_message(self, windows_before):
        time.sleep(0.1)  # Let the message box finish drawing before reading it.
        texts = [' | '.join(filter(None, texts_of(window))) for window in main_windows(self.process)
                 if window not in windows_before]
        if not any(texts):
            return 'ODIN is waiting for something.'
        return f'ODIN shows a message that was NOT answered: {" || ".join(filter(None, texts))}'

    @staticmethod
    def _yes_button(popup, order):
        """The Yes button, if this is the price question in the direction that cannot overpay.

        Never for a market order: it has no such direction.
        """
        parts = {text_of(part).replace('&', ''): part for part in readable_parts(popup)}
        questions = [match for match in map(PRICE_QUESTION.fullmatch, parts) if match]
        harmless = 'lesser' if order.side == BUY else 'greater'
        if order.price != MARKET and len(questions) == 1 and questions[0][1] == harmless:
            return parts.get('Yes')
        return None

    def _closes(self, popup):
        end = time.monotonic() + self.watch_seconds
        while popup in main_windows(self.process):
            if time.monotonic() > end:
                return False
            time.sleep(0.05)
        return True


class OdinPrices:
    """The price of the contract that Market Picture shows now. Other contracts have none."""

    def __init__(self, options):
        self._contracts = {contract.symbol: contract for contract in options.values()}
        self.symbol, self._picture, self.others = None, None, None
        self._quote, self._read_at = None, 0.0

    def show(self, symbol, picture):
        self.symbol, self._picture, self._read_at = symbol, picture, 0.0

    def contract(self, symbol):
        return self._contracts.get(symbol)

    def quote(self, symbol):
        if symbol != self.symbol:
            return self.others.quote(symbol) if self.others else None
        if time.monotonic() - self._read_at > SAME_PRICE_SECONDS:
            try:
                self._quote, self._read_at = self._picture.quote(), time.monotonic()
            except FormError:
                return None  # The engine refuses an order without a price.
        return self._quote


def angel_prices(symbols):
    """Live prices from Angel One. Slow, so only for positions that Market Picture does not show."""
    from prices import AngelPrices
    prices = AngelPrices()
    prices.start()
    try:
        wait_for(prices.ready.is_set, prices, WAIT_SECONDS)
        for symbol in symbols:
            prices.watch(symbol)
            wait_for(lambda: prices.quote(symbol), prices, 10)
    except BaseException:
        prices.close()
        raise
    return prices


def wait_for(condition, prices, seconds):
    end = time.monotonic() + seconds
    while not condition():
        if prices.failed or time.monotonic() > end:
            raise FormError(f'No live prices: {prices.status}')
        time.sleep(0.1)


class Stopwatch:
    """Prints lines with the seconds since the last start() in front."""

    def __init__(self):
        self.start()

    def start(self):
        self._started = time.monotonic()

    def __call__(self, text):
        print(f'{time.monotonic() - self._started:6.2f} s  {text}', flush=True)


class Trader:
    """Takes orders one after another. What stays the same between them is loaded only once."""

    def __init__(self, folder, testing):
        self.testing, self.say = testing, Stopwatch()
        self.more_waiting = lambda: False  # True if the next line is already typed or pasted.
        self.busy = threading.RLock()  # Held while anything is done in ODIN.
        self.options = todays_options()
        self.client = json.loads(SETTINGS.read_text(encoding='utf-8'))['client']
        self.prices = OdinPrices(self.options)
        self.sender = OdinSender(self.prices, self.client, PROCESS, submit=not testing, say=self.say)
        self.engine = Engine(Limits.load(HERE / 'limits.json'), self.prices, self.sender, folder,
                             clock=now_ist)

    def ready(self, side, symbol, expiry, strike, option):
        """Have the right order form open, and a live price. Nothing is typed into the form."""
        contract = find_option(self.options, symbol, expiry, strike, option)
        if unlock(PROCESS):
            self.say('ODIN was locked. The saved password unlocked it.')
        shown = symbol, expiry, strike, option
        self.sender.prepared = None
        picture = show_contract(self.sender.odin, *shown, contract.token, self.say)
        open_form(self.sender.odin, picture, side, expected_form(side, *shown, '', '', self.client),
                  self.say, RealForm)
        picture.wait_for_price()
        self.prices.show(contract.symbol, picture)
        self.sender.prepared = contract.symbol, side
        return contract

    def prepare(self, *wanted):
        self.say.start()
        self.ready(*wanted)
        self.say(f'READY for: {" ".join(wanted)} <quantity> <price, or nothing for a market order>')
        print('Careful: Enter in the ODIN form places a REAL order.')
        return 0

    def order(self, side, symbol, expiry, strike, option, quantity, price='0'):
        """Send one order, without a price a market order. Returns 0 if placed, or if a test went well."""
        self.say.start()
        if self.engine.stop_reason:
            raise FormError(f'{self.engine.stop_reason}\nCheck the last order with F3 in ODIN, then '
                            'use: checked placed, checked filled or checked rejected')
        quantity, price = int(quantity), to_paise(price)
        contract = self.ready(side, symbol, expiry, strike, option)
        switched = self.sender.odin.switched  # Sending closes the form, and with it this note.
        held = {each.symbol for each in self.engine.positions().values() if each.net}
        try:
            if held - {contract.symbol}:  # The daily loss limit needs these prices too.
                self.say('Getting prices from Angel One for your other open positions...')
                self.prices.others = angel_prices(held - {contract.symbol})
            order = self.engine.submit(Order(contract.symbol, side, quantity, price, source='real'))
            if order.status == 'waiting':
                self.engine.step()
        finally:
            if self.prices.others:
                self.prices.others.close()
                self.prices.others = None
        print(f'{now_ist():%H:%M:%S} {side} {quantity} {contract.label} {at(order)}')
        if self.testing:
            print(f'{order.reason}\nNOTHING WAS SENT. If the form is open: Enter in it places a REAL order.')
            return 0 if order.reason == TEST_PASSED else 1
        if switched and order.status in ('placed', 'unsure'):
            print('The contract was changed in the open form. So check in F3 that the order is for:\n'
                  f'  {side} {quantity} {symbol} {expiry} {strike} {option} {at(order)}')
        if order.status == 'unsure':
            print(f'{order.reason}\nLOCKED. Deal with the message in ODIN, check F3, then use: '
                  'checked placed, checked filled or checked rejected')
            return 1
        if order.status != 'placed':
            print(f'{order.status.upper()}: {order.reason}')
            return 1
        print(f'{order.reason}\nLook at F3 in ODIN: the exchange can still reject the order.')
        if self.more_waiting():
            return 0  # The next order opens its own form. One for this contract would only cost time.
        try:
            self.prepare(side, symbol, expiry, strike, option)
        except FormError as error:  # The order itself is done.
            print(f'The form for the next order could not be prepared: {error}')
        return 0


def record_check(engine, status):
    unsure = [order for order in engine.orders.values() if order.status == 'unsure']
    if not unsure:
        print('There is no order waiting to be checked today.')
        return 1
    for order in unsure:
        engine.resolve(order.id, status)
        print(f'{order.side} {order.quantity} {order.label} {at(order)}: {status}')
    engine.resume()
    print('The next order is allowed again.')
    return 0


def parse(words):
    """Return (kind, values): 'order', 'test', 'ready' or 'checked'. The kind is '' if unclear."""
    values = [word.upper() for word in words]
    kind = values[0].lower() if values[:1] in (['TEST'], ['READY'], ['CHECKED']) else 'order'
    if kind != 'order':
        values = values[1:]
    if kind == 'checked':
        good = len(values) == 1 and values[0] in ('PLACED', 'FILLED', 'REJECTED')
    else:
        good = (len(values) in ((5,) if kind == 'ready' else (6, 7)) and values[0] in KINDS
                and values[4] in TYPES)
    return (kind, values) if good else ('', [])


@contextmanager
def only_one():
    """Two programs must never press keys in ODIN at the same time."""
    DATA.mkdir(parents=True, exist_ok=True)
    with (DATA / 'real.lock').open('w') as lock:
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise FormError('The bot is already running in another window. Use that one.') from None
        yield


def is_administrator():
    if ctypes.windll.shell32.IsUserAnAdmin():
        return True
    print('Open a terminal with "Run as administrator" first. Nothing was sent.')
    return False


def main(arguments):
    kind, values = parse(arguments)
    if not kind:
        print(__doc__)
        return 2
    if kind != 'checked' and not is_administrator():
        return 1
    try:
        with only_one(), tempfile.TemporaryDirectory() as scratch:
            if kind == 'checked':
                engine = Engine(Limits.load(HERE / 'limits.json'), None, OdinSender(None, ''), DATA)
                return record_check(engine, values[0].lower())
            # A test must not count as a real order, so it gets a log that is thrown away.
            testing = kind != 'order'
            trader = Trader(scratch if testing else DATA, testing)
            return trader.prepare(*values) if kind == 'ready' else trader.order(*values)
    except (FormError, ValueError) as error:
        print(f'STOPPED, nothing was sent. {error}')
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
