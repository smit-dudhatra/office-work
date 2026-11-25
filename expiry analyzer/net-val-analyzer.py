#!/usr/bin/env python3
"""Expiry-wise and month-wise Net Val totals from Odin day-wise net position files.

Usage
-----
  python net-val-analyzer.py
  python net-val-analyzer.py "D:\\Trading Data\\Odin File\\2026\\October"
  python net-val-analyzer.py "D:\\...\\September" "D:\\...\\October"

With no folder argument the script reads DEFAULT_FOLDER below. Every file in
the given folder(s) and all of their sub-folders is looked at. Files with
identical contents (e.g. the same export saved in two folders) are read once,
and so are NP exports with identical trades (the same day exported twice a few
minutes apart, where only market price and MTM differ).

  * Odin NP exports (tab-separated '.xls') are the main source. Only Ser/Exp,
    Strike Price, Option Type, Net Val, Net Lot, Sell Lot and Buy Lot are used.
    Rows are matched on expiry, strike and option type across all clients:
    the files hold one book that moved between client accounts over time.
  * '<Month> <Year> Premium.xlsx' sheets fill in trading days that have no NP
    export: that day's amount is the sheet's 'Today' value, which equals the
    Odin Net Val total on days that have both. The year is taken from the file
    name because some sheets carry the wrong year in their Date column.
  * 'Total Lots' sheets and trade P&L workbooks ('Odin Naimish ...xlsx') are
    recognised but not added: every daily copy of the P&L workbook repeats all
    earlier months, and the lots shown here come from the NP exports.
  * Anything else is listed by name and not read.

Output
------
1. Expiry summary (NP exports only). Net Val and Net Lot are summed per strike
   and option type, then rolled up per expiry. Amount is the plain sum of Net
   Val, so premium on positions that are still open is included. Total Net
   Lots keeps its sign: shorts and longs cancel, and a fully closed expiry
   shows 0.
2. One section per expiry that still has an open position, listing Strike
   Price, Option Type (CE/PE) and Net Lots (positive = net long, negative =
   net short). Strikes that net to 0 lots are left out. Expiries on or after
   the latest file date are shown as OPEN POSITION; earlier ones as EXPIRED
   WITHOUT CLOSING TRADE, since the files hold no trade that closed them
   (they expired, or the expiry-day file is missing).
3. Month overview: one table per month with every trading day's amount, the
   running total for the month, and the CE/PE lots sold and bought that day.
   Days taken from a Premium sheet have no lot counts.
4. Monthly summary and the total amount over all months.

The trade date of an NP export comes from its file name: 'NP_2026101_BPT94.xls'
(year, month, day; month and day are not zero-padded, so the earliest expiry
in the file decides between e.g. 1-Nov and 11-Jan), or '1.xls' /
'29 September.xls' inside '<year>/<month>/' folders. When the name cannot be
read, the file's modified time is used.
"""

import argparse
import calendar
import fnmatch
import hashlib
import re
from collections import Counter, defaultdict, namedtuple
from datetime import date, datetime
from pathlib import Path

try:
    import openpyxl
except ImportError:  # .xlsx files are then listed as not read
    openpyxl = None

DEFAULT_FOLDER = r'D:\Trading Data\Odin File\check'
FILE_PATTERN = '*.xls'

# Odin column headers. Columns are looked up by name because the order
# differs between exports (2025 files put Net Lot/Net Price first).
COL_EXPIRY = 'Ser/Exp'
COL_STRIKE = 'Strike Price'
COL_OPT_TYPE = 'Option Type'
COL_NET_VAL = 'Net Val'
COL_NET_LOT = 'Net Lot'
COL_SELL_LOT = 'Sell Lot'
COL_BUY_LOT = 'Buy Lot'
REQUIRED_COLUMNS = (COL_EXPIRY, COL_STRIKE, COL_OPT_TYPE, COL_NET_VAL,
                    COL_NET_LOT)

# '13OCT2026' in most exports, '24-Feb-26' in files re-saved from Excel.
EXPIRY_FORMATS = ('%d%b%Y', '%d-%b-%y', '%d-%b-%Y')

# 'NP_2026101_BPT94': year, then month and day without zero padding.
NP_NAME = re.compile(r'NP_(\d{4})(\d{2,4})(?:_|$)', re.IGNORECASE)

# Month overview lot columns: (heading, option type, NP column).
LOT_COLUMNS = (('CE Sell', 'CE', COL_SELL_LOT), ('PE Sell', 'PE', COL_SELL_LOT),
               ('CE Buy', 'CE', COL_BUY_LOT), ('PE Buy', 'PE', COL_BUY_LOT))
LOT_HEADINGS = tuple(heading for heading, _, _ in LOT_COLUMNS)

# File kinds, in the order they are listed.
ROLES = (('np', 'Odin NP exports'),
         ('premium', 'Premium sheets'),
         ('lots', 'Total Lots sheets'),
         ('trades', 'Trade P&L workbooks'),
         ('other', 'Other files'))

MONTHS = {name.lower()[:3]: num
          for num, name in enumerate(calendar.month_name) if name}

# How many skipped duplicates to name before summing up the rest.
NOTE_LIMIT = 5

# What load() found:
#   rows        [(trade date, expiry, row)] from Odin NP exports
#   days        {trade date: {'amount', 'lots', 'sources'}}; lots is None for
#               days taken from a Premium sheet
#   files       {role: [path]} for every distinct file found
#   duplicates  [(skipped path, kept path)]
#   undated     [(path, trade date)] for NP exports dated by modified time
Scan = namedtuple('Scan', 'rows days files duplicates undated')


def to_float(text):
    text = (text or '').strip().replace(',', '')
    return float(text) if text else 0.0


def parse_expiry(text):
    text = (text or '').strip()
    for fmt in EXPIRY_FORMATS:
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    return None


def month_number(text):
    return MONTHS.get(text.strip().lower()[:3])


def np_name_date(stem, first_expiry):
    """Trade date from 'NP_<year><month><day>_...'. '2026111' can be 1-Nov
    or 11-Jan; the trade date has to fall on or before the earliest expiry
    in the file, so the latest candidate that does is taken."""
    match = NP_NAME.match(stem.strip())
    if not match:
        return None
    year, digits = int(match.group(1)), match.group(2)
    candidates = []
    for split in (1, 2):
        month, day = digits[:split], digits[split:]
        if not 1 <= len(day) <= 2:
            continue
        try:
            candidates.append(date(year, int(month), int(day)))
        except ValueError:
            pass
    fitting = [day for day in candidates
               if first_expiry is None or day <= first_expiry]
    return max(fitting or candidates, default=None)


def file_date(path, first_expiry=None):
    """Return (trade date, True) from 'NP_<year><month><day>_*.xls' or from
    '<day>[ <month>].xls' inside '<year>/<month>/', else (the file's
    modified date, False)."""
    named = np_name_date(path.stem, first_expiry)
    if named:
        return named, True
    match = re.match(r'\s*(\d{1,2})\s*([A-Za-z]*)', path.stem)
    folder_month = month_number(path.parent.name)
    year_name = path.parent.parent.name
    if match and folder_month and year_name.isdigit():
        day = int(match.group(1))
        month = month_number(match.group(2)) if match.group(2) else folder_month
        year = int(year_name)
        # '30 December.xls' kept in the January folder belongs to last year.
        if month and month > folder_month:
            year -= 1
        try:
            return date(year, month, day), True
        except (TypeError, ValueError):
            pass
    return datetime.fromtimestamp(path.stat().st_mtime).date(), False


def read_np(path):
    """Return [(expiry, row)] from a tab-separated Odin export, or None when
    the file is not one."""
    lines = path.read_text(encoding='utf-8', errors='replace').splitlines()
    if not lines:
        return None
    header = [name.strip() for name in lines[0].split('\t')]
    if any(col not in header for col in REQUIRED_COLUMNS):
        return None
    rows = []
    for line in lines[1:]:
        row = dict(zip(header, line.split('\t')))
        # Separator and '(ALL)' total lines have no expiry date.
        expiry = parse_expiry(row.get(COL_EXPIRY))
        if expiry:
            rows.append((expiry, row))
    return rows


def trades_key(file_rows):
    """Fingerprint of the trade columns only, so the same day exported twice
    (market price and MTM differ) is recognised as one."""
    trades = sorted(
        (expiry.isoformat(), to_float(row.get(COL_STRIKE)),
         row.get(COL_OPT_TYPE, '').strip().upper(),
         *(to_float(row.get(column)) for column in
           (COL_NET_LOT, COL_NET_VAL, COL_SELL_LOT, COL_BUY_LOT)))
        for expiry, row in file_rows)
    return hashlib.md5(repr(trades).encode()).hexdigest()


def premium_days(path, header, rows):
    """{trade date: 'Today' amount} from a monthly Premium sheet."""
    i_date, i_today = header.index('date'), header.index('today')
    year = re.search(r'(?<!\d)20\d\d(?!\d)', path.stem)
    days = {}
    for row in rows:
        if len(row) <= max(i_date, i_today):
            continue
        when, amount = row[i_date], row[i_today]
        if (not isinstance(when, datetime) or isinstance(amount, bool)
                or not isinstance(amount, (int, float))):
            continue
        try:
            # 'February 2026 Premium.xlsx' has its dates typed as 2025.
            when = when.date().replace(year=int(year.group())) if year \
                else when.date()
        except ValueError:
            continue
        days[when] = float(amount)
    return days


def read_workbook(path):
    """Return (role, {trade date: amount}) for an .xlsx file. The first row
    of the first sheet tells the kinds apart."""
    if openpyxl is None:
        return 'other', {}
    try:
        book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    except Exception:  # damaged, locked, or not really an .xlsx
        return 'other', {}
    try:
        rows = book.worksheets[0].iter_rows(values_only=True)
        header = [str(cell).strip().lower() if cell is not None else ''
                  for cell in next(rows, ())]
        if 'date' in header and 'today' in header:
            return 'premium', premium_days(path, header, rows)
        if 'sell date' in header and 'p&l' in header:
            return 'trades', {}
        if 'call' in header or 'call sell' in header:
            return 'lots', {}
        return 'other', {}
    finally:
        book.close()


def add_np_day(days, trade_date, file_rows, name):
    day = days.setdefault(trade_date,
                          {'amount': 0.0, 'lots': Counter(), 'sources': []})
    day['sources'].append(name)
    for _, row in file_rows:
        day['amount'] += to_float(row.get(COL_NET_VAL))
        opt_type = row.get(COL_OPT_TYPE, '').strip().upper()
        for heading, lot_type, column in LOT_COLUMNS:
            if opt_type == lot_type:
                day['lots'][heading] += round(to_float(row.get(column)))


def load(folders, pattern=FILE_PATTERN):
    """Walk the folders and all their sub-folders and return a Scan."""
    paths = sorted({path.resolve() for folder in folders
                    for path in Path(folder).rglob('*') if path.is_file()})
    by_bytes = {}
    by_trades = {}  # trades key -> (path, file rows, trade date, dated by name)
    sheet_days = {}
    files = defaultdict(list)
    duplicates = []
    for path in paths:
        digest = hashlib.md5(path.read_bytes()).hexdigest()
        if digest in by_bytes:
            duplicates.append((path, by_bytes[digest]))
            continue
        by_bytes[digest] = path
        name = path.name.lower()
        file_rows = (read_np(path) if fnmatch.fnmatch(name, pattern.lower())
                     else None)
        if file_rows is not None:
            first_expiry = min((exp for exp, _ in file_rows), default=None)
            trade_date, named = file_date(path, first_expiry)
            # Empty exports have nothing to compare, so they never match.
            key = trades_key(file_rows) if file_rows else path
            kept = by_trades.get(key)
            # Of two copies, keep the one dated by its name or folder.
            if kept is None or (named and not kept[3]):
                if kept:
                    duplicates.append((kept[0], path))
                by_trades[key] = (path, file_rows, trade_date, named)
            else:
                duplicates.append((path, kept[0]))
        elif name.endswith('.xlsx'):
            role, found = read_workbook(path)
            for when, amount in found.items():
                sheet_days.setdefault(when, (amount, path.name))
            files[role].append(path)
        else:
            files['other'].append(path)

    rows, days, undated = [], {}, []
    for path, file_rows, trade_date, named in sorted(
            by_trades.values(), key=lambda kept: kept[0]):
        files['np'].append(path)
        if not named:
            undated.append((path, trade_date))
        rows.extend((trade_date, expiry, row) for expiry, row in file_rows)
        add_np_day(days, trade_date, file_rows, path.name)

    # Premium sheets only fill days with no NP export; 0 means no trading.
    for when, (amount, name) in sheet_days.items():
        if when not in days and amount:
            days[when] = {'amount': amount, 'lots': None, 'sources': [name]}
    return Scan(rows, days, files, duplicates, undated)


def strike_totals(rows):
    """Return ({(expiry, strike, option type): {'amount', 'lots'}},
    {expiry: (first trade date, last trade date)})."""
    strikes = defaultdict(lambda: {'amount': 0.0, 'lots': 0})
    dates = {}
    for trade_date, expiry, row in rows:
        key = (expiry, to_float(row.get(COL_STRIKE)),
               row.get(COL_OPT_TYPE, '').strip().upper())
        strikes[key]['amount'] += to_float(row.get(COL_NET_VAL))
        strikes[key]['lots'] += round(to_float(row.get(COL_NET_LOT)))
        first, last = dates.get(expiry, (trade_date, trade_date))
        dates[expiry] = (min(first, trade_date), max(last, trade_date))
    return strikes, dates


def summarize(strikes, dates):
    """Return {expiry: {'amount', 'lots', 'first', 'last'}}."""
    expiries = {}
    for (expiry, _, _), totals in strikes.items():
        summary = expiries.setdefault(expiry, {
            'amount': 0.0, 'lots': 0,
            'first': dates[expiry][0], 'last': dates[expiry][1]})
        summary['amount'] += totals['amount']
        summary['lots'] += totals['lots']
    return expiries


def by_month(days):
    """{(year, month): [trade dates]} in date order."""
    months = defaultdict(list)
    for when in sorted(days):
        months[(when.year, when.month)].append(when)
    return months


def totals_for(days, dates):
    lots = Counter()
    has_lots = False
    for when in dates:
        if days[when]['lots'] is not None:
            lots.update(days[when]['lots'])
            has_lots = True
    return {'amount': sum(days[when]['amount'] for when in dates),
            # '-' when every day came from a Premium sheet (no lot data).
            'lots': [lots[heading] if has_lots else '-'
                     for heading in LOT_HEADINGS],
            'days': len(dates),
            'sheet_days': sum(days[when]['lots'] is None for when in dates)}


def money(value):
    return f'{value:,.2f}'


def show_day(day):
    return day.strftime('%d-%b-%Y')


def show_expiry(expiry):
    return expiry.strftime('%d%b%Y').upper()


def show_strike(strike):
    return f'{strike:g}'


def print_table(headers, rows, right=(), footer=()):
    widths = [max(len(str(cell)) for cell in column)
              for column in zip(headers, *rows, *footer)]
    rule = '  '.join('-' * width for width in widths)

    def line(cells):
        return '  '.join(str(cell).rjust(width) if i in right
                         else str(cell).ljust(width)
                         for i, (cell, width) in enumerate(zip(cells, widths))
                         ).rstrip()

    print(line(headers))
    print(rule)
    for row in rows:
        print(line(row))
    if footer:
        print(rule)
        for row in footer:
            print(line(row))


def show_path(path, folders):
    """Path relative to the scanned folder it was found in."""
    for folder in folders:
        try:
            return str(path.relative_to(Path(folder).resolve()))
        except ValueError:
            pass
    return str(path)


def print_files(scan, folders):
    """What was found in the folders and how each kind of file was used."""
    files, days, duplicates = scan.files, scan.days, scan.duplicates
    found = sum(len(paths) for paths in files.values()) + len(duplicates)
    print(f'Files found: {found}'
          + (f' ({len(duplicates)} duplicate'
             f' cop{"y" if len(duplicates) == 1 else "ies"} skipped)'
             if duplicates else ''))
    sheet_days = sum(day['lots'] is None for day in days.values())
    others = [path.name for path in files['other']]
    notes = {
        'np': 'added',
        'premium': f'used for {sheet_days} day(s) with no NP export',
        'lots': 'not added: lots come from the NP exports',
        'trades': 'not added: each copy repeats earlier months',
        'other': 'not read: ' + ', '.join(others[:5])
                 + (f' (+{len(others) - 5} more)' if len(others) > 5 else ''),
    }
    print_table(('Kind', 'Files', 'Use'),
                [(label, len(files[role]), notes[role])
                 for role, label in ROLES if files[role]],
                right={1})
    if openpyxl is None and any(name.lower().endswith('.xlsx')
                                for name in others):
        print('Install openpyxl to read .xlsx files: '
              'python -m pip install openpyxl')
    for skipped, kept in duplicates[:NOTE_LIMIT]:
        print(f'Skipped {show_path(skipped, folders)}: '
              f'duplicate of {show_path(kept, folders)}')
    if len(duplicates) > NOTE_LIMIT:
        print(f'Skipped {len(duplicates) - NOTE_LIMIT} more duplicate(s)')
    for path, when in scan.undated:
        print(f'Note: {show_path(path, folders)} has no date in its name or '
              f'folder; dated {show_day(when)} from its modified time')
    for when, day in sorted(days.items()):
        if len(day['sources']) > 1:
            print(f'Note: {len(day["sources"])} different NP exports are dated'
                  f' {show_day(when)} and all were added: '
                  + ', '.join(day['sources']))


def print_summary(expiries):
    rows = [(show_expiry(expiry), money(summary['amount']),
             show_day(summary['first']), show_day(summary['last']),
             summary['lots'])
            for expiry, summary in sorted(expiries.items())]
    rows.append(('TOTAL',
                 money(sum(s['amount'] for s in expiries.values())),
                 '', '', sum(s['lots'] for s in expiries.values())))
    print_table(('Expiry Date', 'Amount', 'First Day Position Found',
                 'Last Day Position Found', 'Total Net Lots'),
                rows, right={1, 4})


def print_open_positions(strikes, as_of):
    """One section per expiry listing strikes whose net lots are not 0.
    Expiries before as_of (the latest file date) are listed separately: the
    files hold no trade that closed those lots."""
    open_by_expiry = defaultdict(list)
    for (expiry, strike, opt_type), totals in sorted(strikes.items()):
        if totals['lots']:
            open_by_expiry[expiry].append((strike, opt_type, totals['lots']))

    live = {e: p for e, p in open_by_expiry.items() if e >= as_of}
    expired = {e: p for e, p in open_by_expiry.items() if e < as_of}
    for title, group in (('OPEN POSITION', live),
                         ('EXPIRED WITHOUT CLOSING TRADE', expired)):
        for expiry, positions in sorted(group.items()):
            ce = sum(lots for _, opt, lots in positions if opt == 'CE')
            pe = sum(lots for _, opt, lots in positions if opt == 'PE')
            print(f'\n{title} - {show_expiry(expiry)}')
            print_table(('Strike Price', 'Option Type', 'Net Lots'),
                        [(show_strike(strike), opt_type, lots)
                         for strike, opt_type, lots in positions],
                        right={0, 2},
                        footer=[('CE total', '', ce), ('PE total', '', pe),
                                ('TOTAL', '', ce + pe)])


def print_month_overview(days):
    """One table per month: each trading day's amount, the running total for
    the month, and the CE/PE lots sold and bought that day."""
    headers = ('Date', 'Day', 'Amount', 'Running', *LOT_HEADINGS, 'Source')
    right = set(range(2, 4 + len(LOT_HEADINGS)))
    for (year, month), dates in by_month(days).items():
        running = 0.0
        rows = []
        for when in dates:
            day = days[when]
            running += day['amount']
            lots = (['-'] * len(LOT_HEADINGS) if day['lots'] is None
                    else [day['lots'][heading] for heading in LOT_HEADINGS])
            rows.append((show_day(when), when.strftime('%A'),
                         money(day['amount']), money(running), *lots,
                         ', '.join(day['sources'])))
        totals = totals_for(days, dates)
        print(f'\nMONTH OVERVIEW - {calendar.month_name[month].upper()} {year}')
        print_table(headers, rows, right=right,
                    footer=[(f'{calendar.month_abbr[month].upper()} TOTAL', '',
                             money(totals['amount']), '', *totals['lots'],
                             '')])


def print_monthly_summary(days):
    months = by_month(days)
    rows = []
    for (year, month), dates in months.items():
        totals = totals_for(days, dates)
        rows.append((f'{calendar.month_abbr[month]} {year}', totals['days'],
                     totals['sheet_days'] or '', money(totals['amount']),
                     *totals['lots']))
    grand = totals_for(days, sorted(days))
    print('\nMONTHLY SUMMARY')
    print_table(('Month', 'Days', 'From Sheet', 'Amount', *LOT_HEADINGS),
                rows, right=set(range(1, 4 + len(LOT_HEADINGS))),
                footer=[('TOTAL', grand['days'], grand['sheet_days'] or '',
                         money(grand['amount']), *grand['lots'])])

    print(f'\nTOTAL AMOUNT: {money(grand["amount"])}')
    if grand['sheet_days']:
        from_sheets = sum(day['amount'] for day in days.values()
                          if day['lots'] is None)
        print(f'  of which {money(from_sheets)} on {grand["sheet_days"]} '
              'day(s) taken from Premium sheets (no NP export); '
              'lots on those days are shown as -')


def main():
    parser = argparse.ArgumentParser(
        description='Expiry-wise and month-wise Net Val totals from Odin '
                    'files, reading every sub-folder.')
    parser.add_argument('folders', nargs='*', default=[DEFAULT_FOLDER],
                        help='folder(s) to scan, including all sub-folders '
                             f'(default: {DEFAULT_FOLDER})')
    parser.add_argument('--pattern', default=FILE_PATTERN,
                        help='file name pattern of Odin NP exports '
                             f'(default: {FILE_PATTERN})')
    args = parser.parse_args()

    for folder in args.folders:
        if not Path(folder).is_dir():
            parser.error(f'folder not found: {folder}')

    print('Folder(s): ' + ', '.join(args.folders))
    scan = load(args.folders, args.pattern)
    print_files(scan, args.folders)
    if not scan.days:
        print('\nNo trades found.')
        return

    if scan.rows:
        strikes, dates = strike_totals(scan.rows)
        print('\nEXPIRY SUMMARY (Odin NP exports)')
        print_summary(summarize(strikes, dates))
        as_of = max(trade_date for trade_date, _, _ in scan.rows)
        print_open_positions(strikes, as_of)
    print_month_overview(scan.days)
    print_monthly_summary(scan.days)


if __name__ == '__main__':
    main()
