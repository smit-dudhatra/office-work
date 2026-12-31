"""Fill ODIN's open order form and read it back. IT CANNOT SUBMIT: there is no code here that does.
(real_order.py is the program that submits.)

First open the form in ODIN yourself: select the contract in the market watch and press F1 or F2.
Then, from a terminal opened with "Run as administrator" (ODIN runs as administrator too):

  python D:\\office-work\\odin-trader\\odin_form.py BUY NIFTY 05JAN2027 26400 CE 65 1.00

The contract, side, client and order settings must already be right in the form, otherwise nothing
is changed. Only the quantity and price boxes are typed into, one digit at a time, and the digits
go to those two boxes directly, so they cannot end up in another window. Then the whole form is
read back and compared. Close the form with Esc, or press Enter yourself to place a real order.

Add --read to only read and compare. That needs no administrator rights.

The expected client code is kept in data/odin.json, which is not in git: {"client": "..."}
"""
import ctypes
import json
import sys
import time
from ctypes import wintypes
from decimal import Decimal, InvalidOperation
from pathlib import Path

SETTINGS = Path(__file__).resolve().parent / 'data' / 'odin.json'
PROCESS = 'odin95_64.exe'
FORM_TITLE = 'Derivatives Order Entry'
# Control IDs in ODIN Client 10.0.5.0. If an update changes them, the form is simply not found.
FIELDS = {
    'side': 3005, 'exchange': 18532, 'book': 18275, 'instrument': 18277, 'symbol': 18278,
    'expiry': 18257, 'strike': 18256, 'option': 18259, 'quantity': 18260, 'price': 18261,
    'account type': 18273, 'client': 18267, 'product': 18334, 'validity': 18147,
    'trigger price': 18271,
}
NUMBERS = ('strike', 'quantity', 'price')
TYPED = ('quantity', 'price')  # the only fields this program may change
INDEX_NAMES = ('NIFTY', 'BANKNIFTY')

WM_GETTEXT, WM_CHAR, EM_SETSEL = 0x000D, 0x0102, 0x00B1
CB_GETCOUNT, CB_GETLBTEXT, CB_GETLBTEXTLEN = 0x0146, 0x0148, 0x0149
GWL_STYLE, ES_PASSWORD = -16, 0x0020
SMTO_ABORTIFHUNG, TIMEOUT_MS = 0x0002, 1000
user32, kernel32 = ctypes.WinDLL('user32'), ctypes.WinDLL('kernel32')
EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.SendMessageTimeoutW.argtypes = [
    wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p, wintypes.UINT, wintypes.UINT,
    ctypes.POINTER(ctypes.c_size_t)]
user32.GetParent.restype = wintypes.HWND
user32.GetParent.argtypes = [wintypes.HWND]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.QueryFullProcessImageNameW.argtypes = [
    wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]


class FormError(Exception):
    """Something is not exactly as expected. The caller must stop, never guess or retry."""


class NoAnswer(FormError):
    """ODIN did not answer in time, or the window has just closed."""


def send_message(handle, message, wparam, lparam, timeout=TIMEOUT_MS):
    result = ctypes.c_size_t()
    if not user32.SendMessageTimeoutW(handle, message, wparam, lparam, SMTO_ABORTIFHUNG,
                                      timeout, ctypes.byref(result)):
        raise NoAnswer('ODIN did not accept or answer a message. Is this terminal running as '
                       'administrator?')
    return result.value


def text_of(handle):
    buffer = ctypes.create_unicode_buffer(256)
    send_message(handle, WM_GETTEXT, 256, ctypes.cast(buffer, ctypes.c_void_p))
    return buffer.value.strip()


def class_of(handle):
    buffer = ctypes.create_unicode_buffer(128)
    user32.GetClassNameW(handle, buffer, 128)
    return buffer.value


def _process_name(handle):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(handle, ctypes.byref(pid))
    process = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        return ''
    try:
        path, size = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
        kernel32.QueryFullProcessImageNameW(process, 0, path, ctypes.byref(size))
        return Path(path.value).name.lower()
    finally:
        kernel32.CloseHandle(process)


def _windows(enumerate_with, keep):
    """All windows from one of Windows' enumerate functions that `keep` returns true for."""
    found = []

    def visit(handle, _):
        if keep(handle):
            found.append(handle)
        return True

    enumerate_with(EnumProc(visit))
    return found


def main_windows(process):
    """The visible top-level windows of a program, popups included."""
    return _windows(lambda visit: user32.EnumWindows(visit, 0),
                    lambda handle: user32.IsWindowVisible(handle) and _process_name(handle) == process)


def visible_parts(window):
    return _windows(lambda visit: user32.EnumChildWindows(window, visit, 0), user32.IsWindowVisible)


def is_password_box(part):
    return class_of(part).upper() == 'EDIT' and bool(user32.GetWindowLongW(part, GWL_STYLE) & ES_PASSWORD)


def readable_parts(window):
    """Not password boxes: Windows refuses to tell another program what is in them."""
    return [part for part in visible_parts(window) if not is_password_box(part)]


def texts_of(window):
    return [text_of(window), *(text_of(part) for part in readable_parts(window)[:8])]


def ask_list(box, message, wparam, lparam=None, timeout=TIMEOUT_MS):
    """Send a message to a dropdown list, which answers with a negative number if it refuses."""
    answer = ctypes.c_ssize_t(send_message(box, message, wparam, lparam, timeout)).value
    if answer < 0:
        raise FormError('A list in ODIN did not accept a request.')
    return answer


def items_of(box):
    """The items of a dropdown list, as {position: text}."""
    found = {}
    for position in range(ask_list(box, CB_GETCOUNT, 0)):
        text = ctypes.create_unicode_buffer(ask_list(box, CB_GETLBTEXTLEN, position) + 1)
        ask_list(box, CB_GETLBTEXT, position, ctypes.cast(text, ctypes.c_void_p))
        found[position] = text.value.strip()
    return found


class OrderForm:
    """The one visible order form in ODIN."""

    def __init__(self, process=PROCESS):
        mains = main_windows(process)
        if not mains:
            raise FormError('ODIN is not open.')
        by_parent = {}
        for window in mains:
            for handle in visible_parts(window):
                parent = user32.GetParent(handle)
                by_parent.setdefault(parent, {})[user32.GetDlgCtrlID(handle)] = handle
        forms = [controls for controls in by_parent.values()
                 if set(FIELDS.values()) <= set(controls)]
        if len(forms) != 1:
            raise FormError('Open exactly one order form in ODIN first (F1 or F2 on the contract). '
                            f'Forms found: {len(forms)}.')
        self._handles = {name: forms[0][number] for name, number in FIELDS.items()}
        window = user32.GetParent(self._handles['price'])
        titles = []
        while window:
            titles.append(text_of(window))
            window = user32.GetParent(window)
        if not any(title.startswith(FORM_TITLE) for title in titles):
            raise FormError(f'This is not the "{FORM_TITLE}" form.')

    def is_open(self):
        return bool(user32.IsWindowVisible(self._handles['price']))

    def read(self):
        return {name: text_of(handle) for name, handle in self._handles.items()}

    def everything(self):
        """The text of every visible box in the form, to see what ODIN itself changes."""
        window = user32.GetParent(self._handles['price'])
        names = {handle: name for name, handle in self._handles.items()}
        boxes = _windows(lambda visit: user32.EnumChildWindows(window, visit, 0),
                         lambda h: user32.IsWindowVisible(h) and user32.GetParent(h) == window)
        texts = {names.get(h, f'box {user32.GetDlgCtrlID(h)}'): text_of(h) for h in boxes}
        return {'title': text_of(window), **texts}

    def list_box(self, name):
        """The dropdown list for the expiry, strike or CE/PE."""
        if name not in ('expiry', 'strike', 'option'):
            raise FormError(f'{name} is not a list that may be changed.')
        return self._handles[name]

    def type_number(self, name, text):
        """Replace the contents of the quantity or price box, digit by digit."""
        if name not in TYPED or not text or set(text) - set('0123456789.'):
            raise FormError(f'Refusing to type {text!r} into {name}')
        handle = self._handles[name]
        if not user32.IsWindowEnabled(handle):
            raise FormError(f'The {name} box is disabled.')
        send_message(handle, EM_SETSEL, 0, -1)
        for character in text:
            send_message(handle, WM_CHAR, ord(character), 1)


def expected_form(side, symbol, expiry, strike, option, quantity, price, client):
    if symbol not in INDEX_NAMES:
        raise FormError(f'Only {" and ".join(INDEX_NAMES)} options are supported so far.')
    return {
        'side': side, 'exchange': 'NSE', 'book': 'RL', 'instrument': 'OPTIDX', 'symbol': symbol,
        'expiry': expiry, 'strike': strike, 'option': option, 'quantity': quantity, 'price': price,
        'account type': 'CLI', 'client': client, 'product': 'CarryForward', 'validity': 'DAY',
        'trigger price': '',
    }


def differences(actual, expected, skip=()):
    """Every field that is not exactly as expected, as readable text. An empty price counts as 0."""
    wrong = []
    for name, want in expected.items():
        have = actual[name]
        if name in NUMBERS:
            try:
                number = have.replace(',', '') or ('0' if name == 'price' else '')
                same = Decimal(number) == Decimal(want)
            except InvalidOperation:
                same = False
        else:
            same = have.upper() == want.upper()
        if name not in skip and not same:
            wrong.append(f'{name}: form shows {have or "nothing"!r}, expected {want or "nothing"!r}')
    return wrong


def fill(form, expected):
    """Type quantity and price, then compare the whole form. Raises FormError on any difference."""
    before = form.read()
    wrong = differences(before, expected, skip=TYPED)
    if wrong:
        raise FormError('Nothing was changed. The open form is not for this order:\n  '
                        + '\n  '.join(wrong))
    for name in TYPED:
        if differences(before, {name: expected[name]}):
            form.type_number(name, expected[name])
    wrong = differences(form.read(), expected)
    if wrong:
        raise FormError('The form is WRONG after typing. Close it with Esc:\n  '
                        + '\n  '.join(wrong))


def main(arguments):
    read_only = '--read' in arguments
    values = [value.upper() for value in arguments if value != '--read']
    if len(values) != 7 or values[0] not in ('BUY', 'SELL') or values[4] not in ('CE', 'PE'):
        print(__doc__)
        return 2
    if not read_only and not ctypes.windll.shell32.IsUserAnAdmin():
        print('Open a terminal with "Run as administrator" first. Nothing was changed.')
        return 1
    try:
        if not SETTINGS.exists():
            raise FormError(f'Create {SETTINGS} with your client code: {{"client": "..."}}')
        client = json.loads(SETTINGS.read_text(encoding='utf-8'))['client']
        expected = expected_form(*values, client)
        started = time.perf_counter()
        form = OrderForm()
        if read_only:
            wrong = differences(form.read(), expected)
            print('The form matches.' if not wrong else 'Differences:\n  ' + '\n  '.join(wrong))
            return 1 if wrong else 0
        fill(form, expected)
    except FormError as error:
        print(f'STOPPED. {error}')
        return 1
    print(f'The form is filled in and every field matches ({time.perf_counter() - started:.2f} s).')
    print('NOT SUBMITTED. Press Esc in ODIN to close it. Enter in ODIN places a REAL order.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
