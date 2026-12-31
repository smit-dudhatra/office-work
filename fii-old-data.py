"""
Daily FII/DII data, one CSV per month, laid out like Sensibull's "FII History"
table. Every month gets the same columns, whichever source the numbers came
from.

Each group of columns has a chain of sources. When a source is blocked, down,
or has no data for a day, the next one fills that day:

  derivatives OI         Sensibull -> NSE participant-wise OI files
  (call/put OI chg, futures OI and OI chg, the detail columns)
  Nifty / BankNifty      Sensibull -> NSE index close files -> Moneycontrol
  FII / DII cash         Sensibull -> Moneycontrol -> Trendlyne
  FII index futures      Sensibull -> NSE FII statistics .xls -> Trendlyne
  Buy/Sell (Rs Cr)

Sensibull only serves the latest ~7 months (June-December 2026 as of Dec
2026); older months come from the others.

Fallbacks checked against Sensibull on 26 Dec 2026 (compare-fii-sources.py),
raw numbers, 1 Jun - 24 Dec 2026, 144 trading days:

  source        values                          compared  differences
  NSE           open interest, every column       10,368  0
  NSE           Nifty / BankNifty close, chg %       576  0
  NSE           FII index futures Buy/Sell           144  0
  Moneycontrol  FII / DII cash buy, sell, net        864  0
  Moneycontrol  Nifty close, chg %                   288  0
  Trendlyne     FII / DII cash buy, sell, net        864  772, all rounding
  Trendlyne     FII index futures Buy/Sell           144  127, all rounding

  No source missed a trading day Sensibull had, or had one it lacked. The
  files built with --skip sensibull (NSE + Moneycontrol) matched the
  Sensibull files cell for cell. Trendlyne keeps one decimal, so it is at
  most 0.05 Cr off; 36 times that moves a whole-crore cell by 1 Cr
  (Sensibull x.46-x.49 rounds down, Trendlyne x.5 up): FII Cash 4, DII Cash
  5, FII Index Futures Buy/Sell 5, cash_* detail columns 22. No BULLISH /
  BEARISH label changed. Every difference: fii_dii_data/comparison/.

No logins or cookies: Sensibull's anonymous token is fetched on every run.
The NSE .xls needs xlrd (python -m pip install xlrd); without it Trendlyne
fills that column.

Columns
  As on the Sensibull page (en-IN numbers, 2,79,930 shown as 2.8L):
    Date, NIFTY, FII Call OI Chg, FII Put OI Chg,
    FII Index Futures Buy/Sell(Amt), FII Index Futures OI Change (Qty),
    FII Index Futures View, FII Index Futures OI, FII Cash, DII Cash
  Labels: call BULLISH when call OI chg > 0, put BULLISH when put OI chg < 0,
    futures BULLISH when OI change > 0, cash BULLISH when FII net buy > 0.
    Sensibull's own labels follow these rules on every day checked.
  Details:
    date (YYYY-MM-DD), sources (which source filled each group), BANKNIFTY,
    cash_{fii,dii}_{buy,sell} in Rs crore, and for fii/dii/pro/client the
    exact open interest in contracts:
      fut_index_net_oi, fut_stock_net_oi      futures long - short
      call_long/short/net, put_long/short/net index options, net = long - short
      options_net_oi                          call_net - put_net
      ..._chg                                 change from previous trading day

Usage
  python fii-old-data.py                          # January 2026
  python fii-old-data.py 2026-01 2026-02 2026-03
  python fii-old-data.py 2026-10 --skip sensibull # test the fallbacks
  python fii-old-data.py 2026-01 --out D:/some/folder
"""

import argparse
import calendar
import csv
import html
import io
import json
import re
import sys
import time
from collections import Counter
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import requests

UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36')
TIMEOUT = 30

SB_HEADERS = {
    'accept': 'application/json, text/plain, */*',
    'origin': 'https://web.sensibull.com',
    'referer': 'https://web.sensibull.com/',
    'user-agent': UA,
}
# Sets an anonymous access_token cookie, the same call web.sensibull.com makes.
SB_TOKEN_URL = 'https://oxide.sensibull.com/v1/pluto/auth/web/session/a/platform/identify'
SB_DATA_URL = 'https://oxide.sensibull.com/v1/compute/cache/fii_dii_daily'

NSE_OI_URL = 'https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_{d:%d%m%Y}.csv'
NSE_INDEX_URL = 'https://nsearchives.nseindia.com/content/indices/ind_close_all_{d:%d%m%Y}.csv'
NSE_FII_STATS_URL = 'https://nsearchives.nseindia.com/content/fo/fii_stats_{d:%d-%b-%Y}.xls'
NSE_DELAY = 0.3          # seconds between NSE requests
NSE_LOOKBACK_DAYS = 10   # how far back to look for the trading day before the month

MC_CASH_URL = 'https://api.moneycontrol.com/swiftapi/v1/fii_dii/cash'
MC_HEADERS = {'origin': 'https://www.moneycontrol.com', 'referer': 'https://www.moneycontrol.com/'}
TL_MONTH_URL = 'https://trendlyne.com/macro-data/fii-dii-month/cash/{d.day}-{mon}-{d.year}/'

SOURCES = ('sensibull', 'nse', 'moneycontrol', 'trendlyne')

# CSV prefix -> row name in NSE's participant OI file
PARTICIPANTS = {'fii': 'FII', 'dii': 'DII', 'pro': 'Pro', 'client': 'Client'}
LEVELS = ['fut_index_net_oi', 'fut_stock_net_oi',
          'call_long', 'call_short', 'call_net',
          'put_long', 'put_short', 'put_net',
          'options_net_oi']

PAGE_COLUMNS = ['Date', 'NIFTY', 'FII Call OI Chg', 'FII Put OI Chg',
                'FII Index Futures Buy/Sell(Amt)', 'FII Index Futures OI Change (Qty)',
                'FII Index Futures View', 'FII Index Futures OI', 'FII Cash', 'DII Cash']
DETAIL_COLUMNS = (['date', 'sources', 'BANKNIFTY',
                   'cash_fii_buy', 'cash_fii_sell', 'cash_dii_buy', 'cash_dii_sell']
                  + [f'{p}_{c}' for p in PARTICIPANTS for lv in LEVELS for c in (lv, f'{lv}_chg')])
COLUMNS = PAGE_COLUMNS + DETAIL_COLUMNS


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def progress(text=''):
    print(f'\r{text:<40}\r' if not text else f'\r  {text} ', end='', file=sys.stderr, flush=True)


class SourceDown(Exception):
    """A whole-month download already failed for this month (and was logged)."""


class Month:
    """The month being built, with a cache for whole-month downloads."""

    def __init__(self, year, month, skip):
        self.year, self.month, self.skip = year, month, skip
        self.first = date(year, month, 1)
        self.last = date(year, month, calendar.monthrange(year, month)[1])
        self.http = requests.Session()
        self.http.headers['user-agent'] = UA
        self._cache = {}

    def once(self, name, load):
        if name not in self._cache:
            try:
                self._cache[name] = load()
            except Exception as e:      # any failure: log once, then fall back
                self._cache[name] = None
                log(f'  {name}: {e}')
        if self._cache[name] is None:
            raise SourceDown(name)
        return self._cache[name]


def dig(d, *keys):
    for k in keys:
        if not isinstance(d, dict):
            return None
        d = d.get(k)
    return d


def num(text):
    return float(str(text).replace(',', ''))


def per_day(days, fetch_one, label):
    """{day: value} for the days fetch_one has data for. After an error,
    keep what was fetched so the next source only fills the rest."""
    out = {}
    try:
        for d in days:
            progress(f'{label} {d}')
            try:
                v = fetch_one(d)
            except Exception as e:
                if not out:
                    raise
                log(f'\n  {label}: stopped at {d}: {e}')
                break
            if v is not None:
                out[d] = v
    finally:
        progress()
    return out


# ---------------------------------------------------------------- Sensibull

def sensibull_days(m):
    def load():
        s = requests.Session()
        s.headers.update(SB_HEADERS)
        s.get(SB_TOKEN_URL, timeout=TIMEOUT).raise_for_status()
        if 'access_token' not in s.cookies:
            raise RuntimeError('no anonymous access token')
        ym = f'{m.year}-{calendar.month_name[m.month]}'       # e.g. 2026-October
        r = s.get(SB_DATA_URL, params={'year_month': ym}, timeout=TIMEOUT)
        try:
            body = r.json()
        except ValueError:
            body = {}
        # For the month in progress Sensibull also sends the last days of the
        # previous month, so keep only this month's dates.
        prefix = f'{m.year}-{m.month:02d}-'
        days = {date.fromisoformat(k): v for k, v in (body.get('data') or {}).items()
                if k.startswith(prefix)}
        if r.status_code != 200 or not days:
            reason = body.get('errors') or r.text[:80]
            raise LookupError(f'no data for {ym} (HTTP {r.status_code}: {reason})')
        return days
    return m.once('sensibull', load)


def sb_oi(m):
    out = {}
    for d, day in sensibull_days(m).items():
        parts = {}
        for p in PARTICIPANTS:
            f, o = dig(day, 'future', p) or {}, dig(day, 'option', p) or {}
            if not (f or o):
                continue
            v = {'fut_index_net_oi': f.get('futures_outstanding_oi'),
                 'fut_index_net_oi_chg': f.get('futures_outstanding_net_oi'),
                 'fut_stock_net_oi': f.get('futures_stock_outstanding_oi'),
                 'fut_stock_net_oi_chg': f.get('futures_stock_net_oi'),
                 'options_net_oi': o.get('overall_net_oi'),
                 'options_net_oi_chg': o.get('overall_net_oi_change')}
            for side in ('call', 'put'):
                for pos in ('long', 'short'):
                    v[f'{side}_{pos}'] = dig(o, side, pos, 'oi_current')
                    v[f'{side}_{pos}_chg'] = dig(o, side, pos, 'oi_change')
                v[f'{side}_net'] = dig(o, side, 'net_oi')
                v[f'{side}_net_chg'] = dig(o, side, 'net_oi_change')
            parts[p] = v
        out[d] = parts
    return out


def sb_nifty(m, days):
    sb = sensibull_days(m)
    return {d: {'nifty': sb[d]['nifty'], 'nifty_chg': sb[d].get('nifty_change_percent'),
                'banknifty': sb[d].get('banknifty'),
                'banknifty_chg': sb[d].get('banknifty_change_percent')}
            for d in days if d in sb and sb[d].get('nifty') is not None}


def sb_cash(m, days):
    sb = sensibull_days(m)
    out = {}
    for d in days:
        c = dig(sb.get(d), 'cash') or {}
        if c.get('fii') and c.get('dii'):
            out[d] = {f'{p}_{k}': c[p].get(field) for p in ('fii', 'dii')
                      for k, field in (('buy', 'buy'), ('sell', 'sell'), ('net', 'buy_sell_difference'))}
    return out


def sb_fut_amt(m, days):
    sb = sensibull_days(m)
    found = {d: dig(sb.get(d), 'future', 'fii', 'amount-wise', 'net_oi') for d in days}
    return {d: v for d, v in found.items() if v is not None}


# ---------------------------------------------------------------------- NSE

def nse_get(http, url):
    """The response, or None when NSE has no file for that day (404)."""
    time.sleep(NSE_DELAY)
    r = http.get(url, timeout=TIMEOUT)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r


def parse_participant_oi(text):
    """{'FII': {'Future Index Long': 19263, ...}, 'DII': {...}, ...}"""
    lines = list(csv.reader(io.StringIO(text)))
    hi = next(i for i, ln in enumerate(lines) if ln and ln[0].strip() == 'Client Type')
    header = [h.strip() for h in lines[hi]]
    return {ln[0].strip(): {h: int(v) for h, v in zip(header[1:], ln[1:]) if v.strip()}
            for ln in lines[hi + 1:] if ln and ln[0].strip()}


def nse_levels(rec):
    call_net = rec['Option Index Call Long'] - rec['Option Index Call Short']
    put_net = rec['Option Index Put Long'] - rec['Option Index Put Short']
    return {
        'fut_index_net_oi': rec['Future Index Long'] - rec['Future Index Short'],
        'fut_stock_net_oi': rec['Future Stock Long'] - rec['Future Stock Short'],
        'call_long': rec['Option Index Call Long'],
        'call_short': rec['Option Index Call Short'],
        'call_net': call_net,
        'put_long': rec['Option Index Put Long'],
        'put_short': rec['Option Index Put Short'],
        'put_net': put_net,
        'options_net_oi': call_net - put_net,
    }


def nse_day_levels(http, d):
    r = nse_get(http, NSE_OI_URL.format(d=d))
    if r is None:
        return None
    oi = parse_participant_oi(r.text)
    return {p: nse_levels(oi[name]) for p, name in PARTICIPANTS.items()}


def nse_oi(m):
    # The trading day before the month, so the first day gets its _chg values.
    prev = None
    d = m.first - timedelta(days=1)
    for _ in range(NSE_LOOKBACK_DAYS):
        prev = nse_day_levels(m.http, d)
        if prev:
            break
        d -= timedelta(days=1)

    out = {}
    d, last = m.first, min(m.last, date.today())
    try:
        while d <= last:      # every calendar day: weekend special sessions exist
            progress(f'nse OI {d}')
            levels = nse_day_levels(m.http, d)
            if levels:
                out[d] = {p: lv | {f'{k}_chg': v - prev[p][k] if prev else None for k, v in lv.items()}
                          for p, lv in levels.items()}
                prev = levels
            d += timedelta(days=1)
    finally:
        progress()
    return out


def parse_index_close(text):
    """{'Nifty 50': (close, change %), 'Nifty Bank': (...)}"""
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        r = {(k or '').strip(): (v or '').strip() for k, v in r.items()}
        if r.get('Index Name') in ('Nifty 50', 'Nifty Bank'):
            close, pts = float(r['Closing Index Value']), float(r['Points Change'])
            out[r['Index Name']] = (close, pts / (close - pts) * 100)
    return out


def nse_nifty(m, days):
    def one(d):
        r = nse_get(m.http, NSE_INDEX_URL.format(d=d))
        idx = parse_index_close(r.text) if r else {}
        if 'Nifty 50' not in idx:
            return None
        (n, nc), (b, bc) = idx['Nifty 50'], idx.get('Nifty Bank', (None, None))
        return {'nifty': n, 'nifty_chg': nc, 'banknifty': b, 'banknifty_chg': bc}
    return per_day(days, one, 'nse index')


def nse_fut_amt(m, days):
    import xlrd   # optional: python -m pip install xlrd (else Trendlyne fills this)

    def one(d):
        r = nse_get(m.http, NSE_FII_STATS_URL.format(d=d))
        if r is None:
            return None
        sheet = xlrd.open_workbook(file_contents=r.content).sheet_by_index(0)
        for i in range(sheet.nrows):
            row = sheet.row_values(i)
            if str(row[0]).strip().upper() == 'INDEX FUTURES':
                return float(row[2]) - float(row[4])     # buy Rs Cr - sell Rs Cr
        return None
    return per_day(days, one, 'nse fii stats')


# ------------------------------------------------------- Moneycontrol, Trendlyne

def moneycontrol_days(m):
    def load():
        r = m.http.get(MC_CASH_URL, headers=MC_HEADERS, timeout=TIMEOUT, params={
            'section': 'daily', 'startDate': m.first.isoformat(),
            'endDate': m.last.isoformat(), 'responseType': 'json'})
        r.raise_for_status()
        return {date.fromisoformat(x['date']): x for x in r.json()['data']['cash']}
    return m.once('moneycontrol', load)


def mc_cash(m, days):
    mc = moneycontrol_days(m)
    keys = {'fii_buy': 'fiiPurchase', 'fii_sell': 'fiiSales', 'fii_net': 'fiiNet',
            'dii_buy': 'diiPurchase', 'dii_sell': 'diiSale', 'dii_net': 'diiNet'}
    return {d: {k: num(mc[d][field]) for k, field in keys.items()} for d in days if d in mc}


def mc_nifty(m, days):
    mc = moneycontrol_days(m)
    out = {}
    for d in days:
        if d in mc:
            close, prev = num(mc[d]['niftyClose']), num(mc[d]['niftyPrevClose'])
            out[d] = {'nifty': close, 'nifty_chg': (close - prev) / prev * 100,
                      'banknifty': None, 'banknifty_chg': None}
    return out


def trendlyne_tables(m):
    def load():
        r = m.http.get(TL_MONTH_URL.format(d=m.last, mon=m.last.strftime('%b').lower()),
                       timeout=TIMEOUT)
        r.raise_for_status()
        tables = {}
        for table_id, blob in re.findall(r'<table id="([^"]+)"[^>]*?data-jsondata="([^"]*)"', r.text):
            t = json.loads(html.unescape(blob))
            tables[table_id] = [dict(zip(t['headers'], row)) for row in t['data']]
        if not tables:
            raise LookupError('no data tables on the page')
        return tables
    return m.once('trendlyne', load)


def tl_rows(m, id_prefix, days):
    """{day: row} from the Trendlyne table whose id starts with id_prefix."""
    tables = trendlyne_tables(m)
    rows = next((v for k, v in tables.items() if k.startswith(id_prefix)), None)
    if rows is None:
        raise LookupError(f'no {id_prefix} table')
    wanted, out = set(days), {}
    for row in rows:
        try:
            d = date.fromisoformat(str(row['date']))
        except ValueError:          # 'Last 30 Days' and other summary rows
            continue
        if d in wanted:
            out[d] = row
    return out


def tl_cash(m, days):
    keys = {'fii_buy': 'FII Gross Purchase', 'fii_sell': 'FII Gross Sales',
            'fii_net': 'FII Net Purchase / Sales', 'dii_buy': 'DII Gross Purchase',
            'dii_sell': 'DII Gross Sales', 'dii_net': 'DII Net Purchase / Sales'}
    return {d: {k: float(row[field]) for k, field in keys.items()}
            for d, row in tl_rows(m, 'cash-table', days).items()}


def tl_fut_amt(m, days):
    return {d: float(row['FII FUTURES Net Purchase / Sales'])
            for d, row in tl_rows(m, 'fii-fno-index-table', days).items()}


# ------------------------------------------------------------ source chains

OI_CHAIN = [('sensibull', sb_oi), ('nse', nse_oi)]
CHAINS = {
    'nifty': [('sensibull', sb_nifty), ('nse', nse_nifty), ('moneycontrol', mc_nifty)],
    'cash': [('sensibull', sb_cash), ('moneycontrol', mc_cash), ('trendlyne', tl_cash)],
    'fut_amt': [('sensibull', sb_fut_amt), ('nse', nse_fut_amt), ('trendlyne', tl_fut_amt)],
}
GROUPS = ('oi', *CHAINS)


def build_month(m):
    """{day: {group: (value, source)}} for every trading day of the month."""
    oi, oi_source = {}, None
    for name, fetch in OI_CHAIN:
        if name in m.skip:
            continue
        try:
            oi = fetch(m)
        except SourceDown:
            continue
        except Exception as e:
            log(f'  oi from {name} failed: {e}')
            continue
        if oi:
            oi_source = name
            break

    days = sorted(oi)
    got = {d: {'oi': (oi[d], oi_source)} for d in days}
    for group, chain in CHAINS.items():
        for name, fetch in chain:
            need = [d for d in days if group not in got[d]]
            if not need:
                break
            if name in m.skip:
                continue
            try:
                found = fetch(m, need)
            except SourceDown:
                continue
            except Exception as e:
                log(f'  {group} from {name} failed: {e}')
                continue
            for d, v in found.items():
                got[d][group] = (v, name)
        missing = [d.isoformat() for d in days if group not in got[d]]
        if missing:
            log(f'  {group}: no source had {", ".join(missing)}')
    return got


# --------------------------------------------------------------- formatting

def rnd(x, places):
    """Round half away from zero, like the browser does."""
    return Decimal(repr(float(x))).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)


def indian(n):
    """1234567 -> '12,34,567'"""
    s = str(n)
    head, groups = s[:-3], [s[-3:]]
    while head:
        groups.insert(0, head[-2:])
        head = head[:-2]
    return ','.join(groups)


def fmt_num(x, places=0):
    """en-IN number with up to `places` decimals; '' when missing."""
    if x is None:
        return ''
    q = rnd(x, places)
    whole, _, frac = f'{abs(q):f}'.partition('.')
    frac = frac.rstrip('0')
    return ('-' if q < 0 else '') + indian(int(whole)) + (f'.{frac}' if frac else '')


def fmt_compact(x):
    """Sensibull's compact format: 2,79,930 -> 2.8L, 1,23,45,678 -> 1.23Cr."""
    if x is None:
        return ''
    if abs(x) >= 1e7:
        return fmt_num(x / 1e7, 2) + 'Cr'
    if abs(x) >= 1e5:
        return fmt_num(x / 1e5, 2) + 'L'
    return fmt_num(x)


def fmt_crore(x):
    # Exchanges publish 2 decimals; round to those first so every source
    # agrees (Sensibull stores 2551.50 as 2551.4998..., which would show 2,551).
    return '' if x is None else f'{fmt_num(rnd(x, 2))} Cr'


def fmt_index(close, chg):
    """23053.1, 0.512 -> '23053 +0.51%'"""
    if close is None:
        return ''
    return f'{rnd(close, 0)}' + ('' if chg is None else f' {rnd(chg, 2):+}%')


def view(x, bullish_sign=1):
    if not x:
        return ''
    return 'BULLISH' if x * bullish_sign > 0 else 'BEARISH'


def with_view(text, x, bullish_sign=1):
    label = view(x, bullish_sign)
    return f'{text} {label}' if text and label else text


def make_row(d, g):
    oi = g['oi'][0] or {}
    nifty = g['nifty'][0] if 'nifty' in g else {}
    cash = g['cash'][0] if 'cash' in g else {}
    amt = g['fut_amt'][0] if 'fut_amt' in g else None
    fii = oi.get('fii', {})
    call, put, fut_chg = fii.get('call_net_chg'), fii.get('put_net_chg'), fii.get('fut_index_net_oi_chg')
    row = {
        'Date': f'{d.day} {d:%b}',
        'NIFTY': fmt_index(nifty.get('nifty'), nifty.get('nifty_chg')),
        'FII Call OI Chg': with_view(fmt_compact(call), call),
        'FII Put OI Chg': with_view(fmt_compact(put), put, -1),
        'FII Index Futures Buy/Sell(Amt)': fmt_crore(amt),
        'FII Index Futures OI Change (Qty)': fmt_compact(fut_chg),
        'FII Index Futures View': view(fut_chg),
        'FII Index Futures OI': fmt_compact(fii.get('fut_index_net_oi')),
        'FII Cash': with_view(fmt_crore(cash.get('fii_net')), cash.get('fii_net')),
        'DII Cash': fmt_crore(cash.get('dii_net')),
        'date': d.isoformat(),
        'sources': ' '.join(f'{grp}:{g[grp][1] if grp in g else "-"}' for grp in GROUPS),
        'BANKNIFTY': fmt_index(nifty.get('banknifty'), nifty.get('banknifty_chg')),
    }
    for k in ('fii_buy', 'fii_sell', 'dii_buy', 'dii_sell'):
        row[f'cash_{k}'] = fmt_crore(cash.get(k))
    for p in PARTICIPANTS:
        for k, v in oi.get(p, {}).items():
            row[f'{p}_{k}'] = fmt_num(v)
    return row


def write_csv(path, rows):
    with open(path, 'w', newline='', encoding='utf-8') as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS, restval='')
        w.writeheader()
        w.writerows(rows)


# --------------------------------------------------------------------- main

def parse_month(text):
    """'2026-01', '2026-1', '2026-January' or '2026-jan' -> (2026, 1)"""
    y, _, m = text.strip().partition('-')
    names = {n.lower(): i for i, n in enumerate(calendar.month_name) if n}
    names |= {n.lower(): i for i, n in enumerate(calendar.month_abbr) if n}
    month = int(m) if m.isdigit() else names.get(m.lower())
    if not y.isdigit() or not month or not 1 <= month <= 12:
        raise argparse.ArgumentTypeError(f'bad month {text!r}: use YYYY-MM, e.g. 2026-01')
    return int(y), month


def main():
    ap = argparse.ArgumentParser(description='Daily FII/DII data -> one CSV per month, '
                                             'laid out like Sensibull\'s FII History table.')
    ap.add_argument('months', nargs='*', type=parse_month, default=[(2026, 1)],
                    help='months as YYYY-MM (default: 2026-01)')
    ap.add_argument('--skip', nargs='+', choices=SOURCES, default=[], metavar='SOURCE',
                    help=f'never use these sources ({", ".join(SOURCES)}), e.g. to test the fallbacks')
    ap.add_argument('--out', type=Path, default=Path(__file__).resolve().parent / 'fii_dii_data',
                    help='output folder (default: fii_dii_data next to this script)')
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    failed = False
    for year, month in args.months:
        label = f'{year}-{month:02d}'
        log(f'{label}:')
        got = build_month(Month(year, month, set(args.skip)))
        if not got:
            log('  no trading days found')
            failed = True
            continue
        path = args.out / f'fii_dii_{label}.csv'
        write_csv(path, [make_row(d, got[d]) for d in sorted(got)])
        used = []
        for grp in GROUPS:
            counts = Counter(g[grp][1] for g in got.values() if grp in g)
            used.append(f'{grp}: ' + (', '.join(f'{n} ({c})' for n, c in counts.items()) or 'none'))
        print(f'{label}: {len(got)} trading days -> {path}\n  {"; ".join(used)}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
