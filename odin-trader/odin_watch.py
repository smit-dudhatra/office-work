"""Open ODIN's order form for one contract, the way a person does it. IT CANNOT SUBMIT AN ORDER.

  1. If no Market Picture of the same index is open: close an open order form (Esc), select an option
     of that index in the market watch, any strike, and press F5.
  2. In Market Picture, set the expiry, strike and CE/PE, and wait until ODIN shows the exchange's
     own number for exactly that contract.
  3. If an order form for the same side is open, change the contract in it. ODIN must then fill in a
     price that fits the new contract. Without that proof, or without such a form: press F1 (buy) or
     F2 (sell) in Market Picture, and check the new order form.
  4. Wait until Market Picture shows a live price of that contract. It loads during step 3.

Whatever is already right is left as it is, so a prepared form costs almost no time.

real_order.py uses this. Every key goes to one chosen window, never to whatever is in front.
"""
import ctypes
import time
from ctypes import wintypes
from datetime import datetime
from decimal import Decimal

from core import IST, Quote, now_ist, rupees, to_paise
from odin_form import (FIELDS, FORM_TITLE, PROCESS, TYPED, FormError, NoAnswer, OrderForm, ask_list,
                       class_of, differences, expected_form, items_of, kernel32, main_windows, send_message,
                       text_of, texts_of, user32, visible_parts)

WATCH, PICTURE, ORDER_ENTRY = 'Market Watch', 'Market Picture for', 'Order Entry'
AREA_CLASS, LIST_CLASS = 'MDIClient', 'SysListView32'
# Control IDs in the Market Picture of ODIN Client 10.0.5.0.
PICTURE_FIELDS = {'exchange': 4088, 'segment': 4870, 'instrument': 4580, 'symbol': 4583,
                  'expiry': 4592, 'strike': 3471, 'option': 4591, 'contract number': 4615}
# What Market Picture shows about the market. "updated" is the time of ODIN's last update.
MARKET_FIELDS = {'last price': 4602, 'last trade': 4605, 'updated': 4614, 'volume': 4608, 'OI': 4600}
MARKET_TIME = '%I:%M:%S %p %d/%m/%Y'
CHOSEN = ('expiry', 'strike', 'option')  # the only fields this program changes, in this order
KEYS = {'BUY': (0x70, 0x3B), 'SELL': (0x71, 0x3C), 'F5': (0x74, 0x3F), 'Esc': (0x1B, 0x01),
        'Enter': (0x0D, 0x1C)}  # key code, scan code

WM_MDIACTIVATE, WM_MDIGETACTIVE = 0x0222, 0x0229
WM_KEYDOWN, WM_KEYUP, WM_COMMAND = 0x0100, 0x0101, 0x0111
CB_SETCURSEL, CB_FINDSTRINGEXACT, CBN_SELCHANGE = 0x014E, 0x0158, 1
LVM_GETITEMCOUNT, LVM_GETNEXTITEM, LVM_ENSUREVISIBLE = 0x1004, 0x100C, 0x1013
LVM_SETITEMSTATE, LVM_GETSELECTEDCOUNT = 0x102B, 0x1032
LVIS_SELECTED_AND_FOCUSED, LVNI_SELECTED = 0x0003, 0x0002
FIRST = 0xFFFFFFFFFFFFFFFF  # -1: "start searching at the first row", or "all rows"

OPEN_SECONDS = 4  # for one window to open or close
CONTRACT_SECONDS = 5  # for Market Picture to show the right contract, and then its price
PROOF_SECONDS = 2  # for ODIN to fill in the price of another contract in the open form
MAX_FILLED_IN_PERCENT, MAX_FILLED_IN_PAISE = 3, 10  # how far that may be from the last price
ROW_SECONDS = 1  # for Market Picture to show the contract of a market watch row
HOLD_SECONDS = 0.2  # Everything must stay right this long, because ODIN may still be loading.
ENTER_AFTER_SECONDS = 1.5
CHOOSE_TIMEOUT_MS = 5000
MAX_PRICE_AGE_SECONDS = 60
MAX_ROWS = 8

for name, result, arguments in (
        ('VirtualAllocEx', ctypes.c_void_p, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_size_t,
                                             wintypes.DWORD, wintypes.DWORD]),
        ('VirtualFreeEx', wintypes.BOOL, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_size_t,
                                          wintypes.DWORD]),
        ('WriteProcessMemory', wintypes.BOOL, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p,
                                               ctypes.c_size_t, ctypes.c_void_p])):
    function = getattr(kernel32, name)
    function.restype, function.argtypes = result, arguments
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]


class ListItem(ctypes.Structure):  # LVITEMW
    _fields_ = [('mask', wintypes.UINT), ('row', ctypes.c_int), ('column', ctypes.c_int),
                ('state', wintypes.UINT), ('state_mask', wintypes.UINT), ('text', ctypes.c_void_p),
                ('text_size', ctypes.c_int), ('image', ctypes.c_int), ('data', wintypes.LPARAM),
                ('indent', ctypes.c_int), ('group', ctypes.c_int), ('columns', wintypes.UINT),
                ('column_list', ctypes.c_void_p), ('formats', ctypes.c_void_p),
                ('group_index', ctypes.c_int)]


def press(handle, key):
    """Send a key to one window, whatever window is in front."""
    code, scan = KEYS[key]
    if not user32.PostMessageW(handle, WM_KEYDOWN, code, 1 | scan << 16):
        raise FormError('ODIN did not take a key. Is this terminal running as administrator?')
    user32.PostMessageW(handle, WM_KEYUP, code, ctypes.c_long(1 | scan << 16 | 0xC0000000).value)


def select_row(box, row):
    """Select one row of a list. Windows needs a small scratch area inside ODIN for this request."""
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(box, ctypes.byref(pid))
    process = kernel32.OpenProcess(0x0008 | 0x0020, False, pid.value)
    address = process and kernel32.VirtualAllocEx(process, None, 4096, 0x3000, 0x04)
    try:
        for target, state in ((FIRST, 0), (row, LVIS_SELECTED_AND_FOCUSED)):  # clear, then select
            item = ListItem(state=state, state_mask=LVIS_SELECTED_AND_FOCUSED)
            if not address or not kernel32.WriteProcessMemory(process, address, ctypes.byref(item),
                                                              ctypes.sizeof(item), None):
                raise FormError('No access to ODIN. Is this terminal running as administrator?')
            send_message(box, LVM_SETITEMSTATE, target, address)
    finally:
        if address:
            kernel32.VirtualFreeEx(process, address, 0, 0x8000)
        if process:
            kernel32.CloseHandle(process)
    send_message(box, LVM_ENSUREVISIBLE, row, None)
    if (send_message(box, LVM_GETNEXTITEM, FIRST, LVNI_SELECTED) != row
            or send_message(box, LVM_GETSELECTEDCOUNT, 0, None) != 1):
        raise FormError('ODIN did not select the right row in the market watch.')


def choose(box, name, wanted):
    """Pick an item in an expiry, strike or CE/PE list, then tell ODIN, as when a person picks one."""
    number = user32.GetDlgCtrlID(box)
    if number not in (PICTURE_FIELDS[name], FIELDS[name]) or name not in CHOSEN:
        raise FormError(f'This is not the {name} list.')
    text = ctypes.create_unicode_buffer(f'{Decimal(wanted):.2f}' if name == 'strike' else wanted)
    position = ctypes.c_ssize_t(send_message(box, CB_FINDSTRINGEXACT, FIRST,
                                             ctypes.cast(text, ctypes.c_void_p))).value
    if position < 0:  # Written differently in the list, or not there. Reading it all is slow.
        position = next((place for place, item in items_of(box).items()
                         if not differences({name: item}, {name: wanted})), None)
    if position is not None:
        ask_list(box, CB_SETCURSEL, position)
        # This notice is fixed to one of these lists, so it cannot press a button.
        send_message(user32.GetParent(box), WM_COMMAND, CBN_SELCHANGE << 16 | number, box,
                     CHOOSE_TIMEOUT_MS)


class Odin:
    """ODIN's main window and the windows inside it."""

    def __init__(self, process=PROCESS):
        self.process = process
        areas = [part for window in main_windows(process) for part in visible_parts(window)
                 if class_of(part) == AREA_CLASS]
        if len(areas) != 1:
            raise FormError('ODIN is not open.')
        self.area, self.main = areas[0], user32.GetParent(areas[0])
        self.picture = self.form = None  # the last ones used, to save searching for them again
        self.switched = False  # True if the contract was changed in the form that is open now
        self.unproven = False  # True until ODIN has shown that it took that change

    def is_open(self):
        return bool(user32.IsWindowVisible(self.area))

    def inside(self, words):
        return [part for part in visible_parts(self.area)
                if user32.GetParent(part) == self.area and words in text_of(part)]

    def active(self):
        return send_message(self.area, WM_MDIGETACTIVE, 0, None)

    def activate(self, window):
        """Make one of the inside windows the current one, as clicking on it does."""
        if self.active() != window:
            send_message(self.area, WM_MDIACTIVATE, window, None)
            if self.active() != window:
                raise FormError(f'ODIN did not switch to: {text_of(window)}')

    def open_pictures(self, wanted):
        """The open Market Picture that is nearest to what is wanted, or None if none is suitable."""
        found = [MarketPicture(self, window) for window in self.inside(PICTURE)]
        found = [(len(picture.wrong(wanted)), n, picture) for n, picture in enumerate(found)
                 if not picture.wrong({name: wanted[name] for name in ('instrument', 'symbol')})]
        return min(found)[2] if found else None

    def steady(self, condition, seconds, hold=HOLD_SECONDS):
        """True once the condition has held for a moment. Stops at once if ODIN shows a message.

        While a window opens or closes, ODIN may be too busy to answer. That only means "not yet".
        """
        end, since = time.monotonic() + seconds, None
        while since or time.monotonic() < end:  # What is right at the end may finish its moment.
            if not user32.IsWindowEnabled(self.main):
                messages = [' | '.join(filter(None, texts_of(window)))
                            for window in main_windows(self.process) if user32.IsWindowEnabled(window)]
                raise FormError('ODIN shows a message that was NOT answered: '
                                + ' || '.join(filter(None, messages)))
            try:
                holds = condition()
            except NoAnswer:
                holds = False
            if not holds:
                since = None
            else:
                since = since or time.monotonic()
                if time.monotonic() - since >= hold:
                    return True
            time.sleep(0.02)
        return False

    def market_watch(self):
        """The one visible market watch, as (window, list)."""
        windows = self.inside(WATCH)
        lists = [part for window in windows for part in visible_parts(window)
                 if class_of(part) == LIST_CLASS]
        if len(windows) != 1 or len(lists) != 1:
            raise FormError(f'Show exactly one market watch in ODIN. Found: {len(windows)}.')
        return windows[0], lists[0]

    def close_order_form(self):
        """Close an open derivatives order form with Esc. Returns False if there was none."""
        forms = self.inside(ORDER_ENTRY)
        for form in forms:
            box = [part for part in visible_parts(form) if user32.GetDlgCtrlID(part) == FIELDS['price']]
            if not text_of(form).startswith(FORM_TITLE) or len(box) != 1:
                raise FormError(f'Close this window in ODIN first: {text_of(form)}')
            press(box[0], 'Esc')
        if forms and not self.steady(lambda: not self.inside(ORDER_ENTRY), OPEN_SECONDS, hold=0):
            raise FormError('The old order form did not close with Esc. Close it yourself first.')
        self.form, self.switched, self.unproven = None, False, False
        return bool(forms)

    def open_picture(self, symbol):
        """Press F5 on market watch rows until Market Picture shows an option of this index."""
        window, rows = self.market_watch()
        count = send_message(rows, LVM_GETITEMCOUNT, 0, None)
        selected = ctypes.c_ssize_t(send_message(rows, LVM_GETNEXTITEM, FIRST, LVNI_SELECTED)).value
        order = sorted(range(count), key=lambda row: row != selected)[:MAX_ROWS]
        for row in order:
            before = {each: MarketPicture(self, each).market() for each in self.inside(PICTURE)}
            self.activate(window)
            select_row(rows, row)
            press(rows, 'F5')
            if not self.steady(lambda: self.active() in self.inside(PICTURE), OPEN_SECONDS, hold=0):
                raise FormError('Market Picture did not open with F5.')
            picture = MarketPicture(self, self.active())
            picture.old_market = before.get(picture.window)
            if self.steady(lambda: not picture.wrong({'instrument': 'OPTIDX', 'symbol': symbol}),
                           ROW_SECONDS):
                return picture
        raise FormError(f'None of the {len(order)} rows tried in the market watch is a {symbol} '
                        f'option. Click on one {symbol} option there first.')


class MarketPicture:
    def __init__(self, odin, window):
        self.odin = odin
        controls = {user32.GetDlgCtrlID(part): part for part in visible_parts(window)}
        numbers = {**PICTURE_FIELDS, **MARKET_FIELDS}
        if not set(numbers.values()) <= set(controls):
            raise FormError('This Market Picture does not have the expected boxes.')
        self.window = window
        self.old_market = None  # what it showed for the contract before this one
        self._handles = {name: controls[number] for name, number in numbers.items()}
        self.view = user32.GetParent(self._handles['symbol'])

    def wrong(self, wanted):
        """The names of the fields that do not show what is wanted, with a description of each."""
        shown = {name: text_of(self._handles[name]) for name in wanted}
        return {name: texts[0] for name in wanted
                if (texts := differences(shown, {name: wanted[name]}))}

    def quote(self):
        """The last price as ODIN shows it, or None if it is missing or not live."""
        shown = {name: text_of(self._handles[name]) for name in MARKET_FIELDS}
        try:
            price = to_paise(shown['last price'].replace(',', ''))
            traded, updated = (datetime.strptime(shown[name], MARKET_TIME).replace(tzinfo=IST)
                               for name in ('last trade', 'updated'))
        except ValueError:
            return None
        if price <= 0 or abs((now_ist() - updated).total_seconds()) > MAX_PRICE_AGE_SECONDS:
            return None
        return Quote(price, None, None, traded)

    def market(self):
        return [text_of(self._handles[name]) for name in ('last price', 'last trade', 'volume', 'OI')]

    def show(self, wanted, say=lambda text: None):
        """Set the contract, and wait until every field and the contract number are right.

        One choice can change another: a new expiry may reload the strikes. So this keeps correcting
        the first field that is wrong. That is harmless: nothing here can reach an order form.
        """
        started, entered = time.monotonic(), False

        def right():
            nonlocal entered
            wrong = self.wrong(wanted)
            to_choose = [name for name in CHOSEN if name in wrong]
            if to_choose:
                self.old_market = self.market()
                choose(self._handles[to_choose[0]], to_choose[0], wanted[to_choose[0]])
                say(f'  set {to_choose[0]}')
            elif wrong and not entered and time.monotonic() - started > ENTER_AFTER_SECONDS:
                self.odin.close_order_form()  # Never press Enter while an order form is open.
                self.old_market = self.market()
                press(self._handles['strike'], 'Enter')  # as a person would, to load the contract
                entered = True
                say('  pressed Enter to load the contract')
            return not wrong

        if not self.odin.steady(right, CONTRACT_SECONDS):
            raise FormError('Market Picture does not show the right contract:\n  '
                            + '\n  '.join(self.wrong(wanted).values()))

    def live_quote(self):
        """The number can change before the price does. So after a change of contract, the price only
        counts once it differs from the last one of the contract before."""
        return self.quote() if not self.old_market or self.market() != self.old_market else None

    def wait_for_price(self):
        if not self.odin.steady(self.live_quote, CONTRACT_SECONDS, HOLD_SECONDS if self.old_market else 0):
            raise FormError('Market Picture shows no live price for this contract.')
        self.old_market = None


def show_contract(odin, symbol, expiry, strike, option, contract_number, say=lambda text: None):
    """Make Market Picture show this contract, and return it. The price may still be loading."""
    wanted = {'exchange': 'NSE', 'segment': 'O', 'instrument': 'OPTIDX', 'symbol': symbol,
              'expiry': expiry, 'strike': strike, 'option': option, 'contract number': contract_number}
    picture = odin.picture
    if picture and user32.IsWindowVisible(picture.view) and not picture.wrong(wanted):
        return picture
    picture = odin.picture = odin.open_pictures(wanted)
    if picture and not picture.wrong(wanted):
        return picture
    if not picture:
        if odin.close_order_form():
            say('Esc: closed the order form that was still open.')
        picture = odin.picture = odin.open_picture(symbol)
        say('F5: Market Picture is open.')
    picture.show(wanted, say)
    say(f'Market Picture shows {symbol} {expiry} {strike} {option}, contract number {contract_number}.')
    return picture


def fits(filled_in, last_price):
    """Whether a price that ODIN filled in can belong to a contract with this last price (in paise).

    For a buy, ODIN filled in about 1% more than the last price, rounded to 5 paise.
    """
    try:
        distance = abs(to_paise(filled_in) - last_price)
    except ValueError:
        return False
    return distance <= max(last_price * MAX_FILLED_IN_PERCENT // 100, MAX_FILLED_IN_PAISE)


def switch_form(odin, picture, expected, say):
    """Change expiry, strike and CE/PE in the open form. Returns False if a new form is needed.

    The form could show the new contract while ODIN still uses the old one. So the change only counts
    if ODIN itself then fills in another price, and that price fits the contract in Market Picture.
    """
    form, price_before, filled_in, quote = odin.form, '', '', None
    if not form or not form.is_open() or odin.unproven:
        return False
    try:
        if differences(form.read(), expected, skip=(*TYPED, *CHOSEN)):
            return False  # Another side or client, for example.
    except NoAnswer:
        return False

    def chosen():
        nonlocal price_before
        shown = form.read()
        wrong = [name for name in CHOSEN if differences(shown, {name: expected[name]})]
        if wrong:
            price_before = shown['price']  # What counts is the price after the last change.
            odin.switched = odin.unproven = True
            choose(form.list_box(wrong[0]), wrong[0], expected[wrong[0]])
        return not wrong

    def proven():
        nonlocal filled_in, quote
        shown, quote = form.read(), picture.live_quote()
        filled_in = shown['price']
        return (not differences(shown, expected, skip=TYPED) and filled_in != price_before
                and quote is not None and fits(filled_in, quote.ltp))

    done = odin.steady(chosen, CONTRACT_SECONDS, hold=0) and odin.steady(proven, PROOF_SECONDS)
    prices = (f'ODIN filled in {filled_in or "no price"}, '
              f'last price {rupees(quote.ltp) if quote else "not known yet"}')
    if not done:
        say(f'The change in the open form is NOT proven ({prices}). Opening a new form instead.')
        return False
    odin.unproven, picture.old_market = False, None
    say(f'Changed the contract in the open form. Proof: {prices}.')
    return True


def open_form(odin, picture, side, expected, say=lambda text: None, kind=OrderForm):
    """Return an open order form for the contract in Market Picture. `expected` is what it must show.

    A form that is already open is used if everything in it is right, or can be made right with proof
    (see switch_form). Otherwise it is closed first.
    """
    wrong = []

    def right():
        nonlocal wrong
        try:
            if not odin.form or not odin.form.is_open():
                odin.form = kind(odin.process)
            shown = odin.form.read()
        except FormError as error:
            wrong = [str(error)]
            return False
        wrong = differences(shown, expected, skip=TYPED)
        return not wrong

    if (right() and not odin.unproven) or switch_form(odin, picture, expected, say):
        return odin.form
    if odin.close_order_form():
        say('Esc: closed the order form that was still open.')
    odin.activate(picture.window)
    press(picture.view, side)
    if not odin.steady(right, OPEN_SECONDS):
        raise FormError('The right order form did not open:\n  ' + '\n  '.join(wrong))
    say(f'{"F1" if side == "BUY" else "F2"}: the {side} form is open.')
    return odin.form
