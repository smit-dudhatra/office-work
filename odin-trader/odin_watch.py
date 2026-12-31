"""Find a contract in ODIN's market watch and open its order form. IT CANNOT SUBMIT AN ORDER.

With ODIN open and your market watch visible, from a terminal opened with "Run as administrator":

  python D:\\office-work\\odin-trader\\odin_watch.py BUY NIFTY 05JAN2027 26400 CE

It selects the contract's row and sends F1 (BUY) or F2 (SELL) to the market watch only, then checks
that the form that opens is for the right contract, side and client. Close the form with Esc.

What the market watch contained is saved in data/odin-watch.txt.
"""
import ctypes
import json
import re
import sys
import time
from ctypes import wintypes
from decimal import Decimal, InvalidOperation

from odin_form import (PROCESS, SETTINGS, TYPED, FormError, OrderForm, differences, expected_form,
                       kernel32, main_windows, send_message, text_of, user32, visible_parts)

REPORT = SETTINGS.with_name('odin-watch.txt')
LIST_CLASS = 'SysListView32'
LVM_GETITEMCOUNT, LVM_GETNEXTITEM, LVM_ENSUREVISIBLE = 0x1004, 0x100C, 0x1013
LVM_GETHEADER, LVM_SETITEMSTATE, LVM_GETSELECTEDCOUNT, LVM_GETITEMTEXT = 0x101F, 0x102B, 0x1032, 0x1073
HDM_GETITEMCOUNT, HDM_GETITEM, HDI_TEXT = 0x1200, 0x120B, 0x0002
LVIS_SELECTED_AND_FOCUSED, LVNI_SELECTED = 0x0003, 0x0002
WM_KEYDOWN, WM_KEYUP = 0x0100, 0x0101
KEYS = {'BUY': (0x70, 0x3B), 'SELL': (0x71, 0x3C)}  # F1 and F2: key code, scan code
TEXT_BYTES = 512
OPEN_SECONDS = 4

for name, result, arguments in (
        ('VirtualAllocEx', ctypes.c_void_p, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_size_t,
                                             wintypes.DWORD, wintypes.DWORD]),
        ('VirtualFreeEx', wintypes.BOOL, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_size_t,
                                          wintypes.DWORD]),
        ('ReadProcessMemory', wintypes.BOOL, [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p,
                                              ctypes.c_size_t, ctypes.c_void_p]),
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


class HeaderItem(ctypes.Structure):  # HDITEMW
    _fields_ = [('mask', wintypes.UINT), ('width', ctypes.c_int), ('text', ctypes.c_void_p),
                ('bitmap', ctypes.c_void_p), ('text_size', ctypes.c_int), ('format', ctypes.c_int),
                ('data', wintypes.LPARAM), ('image', ctypes.c_int), ('order', ctypes.c_int),
                ('kind', wintypes.UINT), ('filter', ctypes.c_void_p), ('state', wintypes.UINT)]


class SharedMemory:
    """A small scratch area inside ODIN, which Windows needs for asking a list about its rows."""

    def __init__(self, window):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(window, ctypes.byref(pid))
        self.process = kernel32.OpenProcess(0x0008 | 0x0010 | 0x0020, False, pid.value)
        self.address = self.process and kernel32.VirtualAllocEx(self.process, None, 4096, 0x3000, 0x04)
        if not self.address:
            self.close()
            raise FormError('No access to ODIN. Is this terminal running as administrator?')
        self.text_address = self.address + 1024

    def write(self, item):
        if not kernel32.WriteProcessMemory(self.process, self.address, ctypes.byref(item),
                                           ctypes.sizeof(item), None):
            raise FormError('Could not ask ODIN about its market watch.')
        return self.address

    def read_text(self):
        buffer = ctypes.create_unicode_buffer(TEXT_BYTES // 2)
        if not kernel32.ReadProcessMemory(self.process, self.text_address, buffer, TEXT_BYTES - 2, None):
            raise FormError('Could not read ODIN\'s market watch.')
        return buffer.value.strip()

    def close(self):
        if self.process:
            if self.address:
                kernel32.VirtualFreeEx(self.process, self.address, 0, 0x8000)
            kernel32.CloseHandle(self.process)
            self.process = None


def _class_of(handle):
    buffer = ctypes.create_unicode_buffer(128)
    user32.GetClassNameW(handle, buffer, 128)
    return buffer.value


def _title_above(handle, words):
    window = user32.GetParent(handle)
    while window:
        title = text_of(window)
        if words in title:
            return title
        window = user32.GetParent(window)
    return ''


class MarketWatch:
    """ODIN's one visible market watch."""

    def __init__(self, process=PROCESS):
        windows = main_windows(process)
        if not windows:
            raise FormError('ODIN is not open.')
        lists = [part for window in windows for part in visible_parts(window)
                 if _class_of(part) == LIST_CLASS and _title_above(part, 'Market Watch')]
        if len(lists) != 1:
            raise FormError(f'Show exactly one market watch in ODIN. Found: {len(lists)}.')
        self.handle = lists[0]
        self.title = _title_above(self.handle, 'Market Watch')

    def read(self):
        """Return (column names, rows), where each row is a list of texts."""
        memory = SharedMemory(self.handle)
        try:
            header = send_message(self.handle, LVM_GETHEADER, 0, None)
            names = []
            for column in range(send_message(header, HDM_GETITEMCOUNT, 0, None)):
                item = HeaderItem(mask=HDI_TEXT, text=memory.text_address, text_size=TEXT_BYTES // 2)
                send_message(header, HDM_GETITEM, column, memory.write(item))
                names.append(memory.read_text())
            rows = []
            for row in range(send_message(self.handle, LVM_GETITEMCOUNT, 0, None)):
                cells = []
                for column in range(len(names)):
                    item = ListItem(column=column, text=memory.text_address, text_size=TEXT_BYTES // 2)
                    send_message(self.handle, LVM_GETITEMTEXT, row, memory.write(item))
                    cells.append(memory.read_text())
                rows.append(cells)
            return names, rows
        finally:
            memory.close()

    def select(self, row):
        memory = SharedMemory(self.handle)
        try:
            for target, state in ((-1, 0), (row, LVIS_SELECTED_AND_FOCUSED)):  # clear, then select
                item = ListItem(state=state, state_mask=LVIS_SELECTED_AND_FOCUSED)
                send_message(self.handle, LVM_SETITEMSTATE, target & 0xFFFFFFFFFFFFFFFF,
                             memory.write(item))
        finally:
            memory.close()
        send_message(self.handle, LVM_ENSUREVISIBLE, row, None)
        selected = send_message(self.handle, LVM_GETNEXTITEM, 0xFFFFFFFFFFFFFFFF, LVNI_SELECTED)
        if selected != row or send_message(self.handle, LVM_GETSELECTEDCOUNT, 0, None) != 1:
            raise FormError('ODIN did not select the right row.')

    def press(self, side):
        """Send F1 or F2 to the market watch itself, whatever window is in front."""
        key, scan = KEYS[side]
        for message, extra in ((WM_KEYDOWN, 0), (WM_KEYUP, 0xC0000000)):
            lparam = ctypes.c_long(1 | scan << 16 | extra).value
            if not user32.PostMessageW(self.handle, message, key, lparam):
                raise FormError('ODIN did not take the key. Is this terminal running as administrator?')


def matching_rows(names, rows, symbol, expiry, strike, option):
    """Row numbers that show this contract, in separate columns or as one combined name."""
    short = expiry[:5] + expiry[7:]
    combined = {symbol + date + strike + option for date in (expiry, short)}
    strikes = [n for n, name in enumerate(names) if 'STRIKE' in name.upper()] or range(len(names))

    def is_strike(text):
        try:
            return Decimal(text.replace(',', '')) == Decimal(strike)
        except InvalidOperation:
            return False

    found = []
    for number, cells in enumerate(rows):
        plain = [re.sub(r'\.0+(?=\D|$)|[^A-Z0-9.]', '', cell.upper()) for cell in cells]
        separate = (symbol in plain and option in plain and (expiry in plain or short in plain)
                    and any(is_strike(cells[n]) for n in strikes))
        if separate or combined & set(plain):
            found.append(number)
    return found


def open_form(side, symbol, expiry, strike, option, client, process=PROCESS, report=None):
    """Open the order form for a contract in the market watch, and return it once it is checked."""
    expected = expected_form(side, symbol, expiry, strike, option, '', '', client)
    try:
        form = OrderForm(process)
    except FormError:
        form = None
    if form:
        raise FormError('An order form is already open. Close it with Esc first.')
    watch = MarketWatch(process)
    names, rows = watch.read()
    if report:
        report(watch.title, names, rows)
    found = matching_rows(names, rows, symbol, expiry, strike, option)
    if len(found) != 1:
        raise FormError(f'{symbol} {expiry} {strike} {option} is in the market watch {len(found)} '
                        'times. It must be there exactly once.')
    watch.select(found[0])
    watch.press(side)
    end = time.monotonic() + OPEN_SECONDS
    while True:
        try:
            form = OrderForm(process)
            wrong = differences(form.read(), expected, skip=TYPED)
            if not wrong:
                return form
        except FormError as error:
            wrong = [str(error)]
        if time.monotonic() > end:
            raise FormError('The right order form did not open:\n  ' + '\n  '.join(wrong))
        time.sleep(0.05)


def save_report(title, names, rows):
    lines = [title, ' | '.join(names), *(' | '.join(row) for row in rows)]
    REPORT.write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(f'Market watch "{title}": {len(rows)} rows, columns: {", ".join(filter(None, names))}')


def main(arguments):
    values = [value.upper() for value in arguments]
    if len(values) != 5 or values[0] not in KEYS or values[4] not in ('CE', 'PE'):
        print(__doc__)
        return 2
    if not ctypes.windll.shell32.IsUserAnAdmin():
        print('Open a terminal with "Run as administrator" first. Nothing was done.')
        return 1
    try:
        client = json.loads(SETTINGS.read_text(encoding='utf-8'))['client']
        started = time.perf_counter()
        form = open_form(*values, client, report=save_report)
    except FormError as error:
        print(f'STOPPED. {error}')
        return 1
    fields = form.read()
    print(f'The right form is open ({time.perf_counter() - started:.2f} s): {" ".join(values)}, '
          f'quantity {fields["quantity"]}, price {fields["price"]}.')
    print('NOT SUBMITTED. Click on ODIN and press Esc to close it. Do not press Enter.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
