"""
Check every non-Sensibull source used by fii-old-data.py against Sensibull,
day by day, on the raw numbers each site publishes (not the rounded CSV cells).

  group    values                                        sources checked
  oi       fii/dii/pro/client open interest (contracts)   NSE participant-wise OI files
  nifty    NIFTY / BANKNIFTY close and change %           NSE index close files,
                                                          Moneycontrol (Nifty only)
  cash     FII / DII buy, sell, net (Rs Cr)               Moneycontrol, Trendlyne
  fut_amt  FII index futures buy - sell (Rs Cr)           NSE FII statistics .xls, Trendlyne

Precision: open interest exactly; closes, change % and crore figures to 2
decimals. Trendlyne publishes 1 decimal, so a gap of up to 0.05 there is
listed as 'rounding', not 'mismatch'. in_csv says whether the difference
changes a cell that fii-old-data.py writes.

Writes to --out (default fii_dii_data/comparison):
  differences_<first>_to_<last>.csv   one row per differing value or missing day
  summary_<first>_to_<last>.csv       per month, group and source: what was checked

Usage
  python compare-fii-sources.py                    # June 2026 to this month
  python compare-fii-sources.py 2026-10 2026-11

Last run: 26 Dec 2026, 2026-06 to 2026-12 (1 Jun - 24 Dec, 144 trading days)

  source        group     values compared  mismatch  rounding  missing days
  NSE           oi                 10,368         0         -             0
  NSE           nifty                 576         0         -             0
  NSE           fut_amt               144         0         -             0
  Moneycontrol  cash                  864         0         -             0
  Moneycontrol  nifty                 288         0         -             0
  Trendlyne     cash                  864         0       772             0
  Trendlyne     fut_amt               144         0       127             0

  NSE and Moneycontrol match Sensibull exactly. All 899 differences are
  Trendlyne's one-decimal rounding (at most 0.05 Cr); 36 of them move a
  whole-crore CSV cell by 1 Cr (Sensibull x.46-x.49 rounds down, Trendlyne
  x.5 up): FII Cash 4, DII Cash 5, FII Index Futures Buy/Sell 5, cash_*
  detail columns 22. No BULLISH / BEARISH label changed. Results:
  fii_dii_data/comparison/differences_2026-06_to_2026-12.csv and
  summary_2026-06_to_2026-12.csv.
"""

import argparse
import csv
import importlib.util
import sys
from collections import Counter
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('fii_old_data', HERE / 'fii-old-data.py')
fd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fd)

SB = 'sensibull'
OTHERS = {'oi': ['nse'],
          'nifty': ['nse', 'moneycontrol'],
          'cash': ['moneycontrol', 'trendlyne'],
          'fut_amt': ['nse', 'trendlyne']}

OI_FIELDS = [f'{p}_{lv}{suf}' for p in fd.PARTICIPANTS for lv in fd.LEVELS for suf in ('', '_chg')]
FIELDS = {
    'oi': OI_FIELDS,
    'nifty': ['nifty', 'nifty_chg', 'banknifty', 'banknifty_chg'],
    'cash': ['fii_buy', 'fii_sell', 'fii_net', 'dii_buy', 'dii_sell', 'dii_net'],
    'fut_amt': ['fut_amt'],
}
NO_FIELDS = {('nifty', 'moneycontrol'): {'banknifty', 'banknifty_chg'}}   # source never has them

PAGE_COLUMN = {
    'fii_call_net_chg': 'FII Call OI Chg', 'fii_put_net_chg': 'FII Put OI Chg',
    'fii_fut_index_net_oi_chg': 'FII Index Futures OI Change (Qty)',
    'fii_fut_index_net_oi': 'FII Index Futures OI',
    'nifty': 'NIFTY', 'nifty_chg': 'NIFTY', 'banknifty': 'BANKNIFTY', 'banknifty_chg': 'BANKNIFTY',
    'fii_net': 'FII Cash', 'dii_net': 'DII Cash',
    'fut_amt': 'FII Index Futures Buy/Sell(Amt)',
}

DIFF_COLUMNS = ['date', 'group', 'source', 'field', 'csv_column',
                'sensibull', 'other', 'diff', 'kind', 'in_csv']
SUMMARY_COLUMNS = ['month', 'group', 'source', 'status', 'days_compared', 'values_compared',
                   'mismatch', 'mismatch_in_csv', 'rounding',
                   'missing_in_sensibull', 'missing_in_source']

# Keep the last message fii-old-data.py logged, to explain a failed download.
_logged = []
_log = fd.log
fd.log = lambda msg: (_logged.append(str(msg).strip()), _log(msg))


def value_kind(group, field):
    if group == 'oi':
        return 'exact'
    if field in ('nifty', 'banknifty'):
        return 'close'
    return 'pct' if field.endswith('_chg') else 'crore'


def key(x, kind):
    """The value at the precision the sites publish."""
    return int(round(x)) if kind == 'exact' else fd.rnd(x, 2)


def shown(x, kind):
    """The text fii-old-data.py writes for this value."""
    return {'exact': fd.fmt_num,
            'close': lambda v: str(fd.rnd(v, 0)),
            'pct': lambda v: str(fd.rnd(v, 2)),
            'crore': fd.fmt_crore}[kind](x)


def csv_column(group, field):
    if group == 'oi':
        return field + (f' + {PAGE_COLUMN[field]}' if field in PAGE_COLUMN else '')
    if group == 'cash' and field not in PAGE_COLUMN:
        return f'cash_{field}'
    return PAGE_COLUMN[field]


def flatten(group, value):
    """One day's value from a fetch function -> {field: number}."""
    if group == 'oi':
        return {f'{p}_{k}': v for p, levels in value.items() for k, v in levels.items()}
    if group == 'fut_amt':
        return {'fut_amt': value}
    return dict(value)


def fetch_all(m):
    """({(group, source): {day: {field: value}}}, {(group, source): error}, days)"""
    data, errors, down = {}, {}, {}

    def get(group, source, fn, *args):
        _logged.clear()
        try:
            data[(group, source)] = {d: flatten(group, v) for d, v in fn(m, *args).items()}
        except fd.SourceDown as e:     # whole-month download failed; first call logged why
            errors[(group, source)] = down.setdefault(str(e), _logged[-1] if _logged else str(e))
        except Exception as e:
            errors[(group, source)] = str(e) or type(e).__name__

    get('oi', SB, fd.sb_oi)
    get('oi', 'nse', fd.nse_oi)
    days = sorted(set(data.get(('oi', SB), {})) | set(data.get(('oi', 'nse'), {})))
    get('nifty', SB, fd.sb_nifty, days)
    get('cash', SB, fd.sb_cash, days)
    get('fut_amt', SB, fd.sb_fut_amt, days)
    get('nifty', 'nse', fd.nse_nifty, days)
    get('nifty', 'moneycontrol', fd.mc_nifty, days)
    get('cash', 'moneycontrol', fd.mc_cash, days)
    get('cash', 'trendlyne', fd.tl_cash, days)
    get('fut_amt', 'nse', fd.nse_fut_amt, days)
    get('fut_amt', 'trendlyne', fd.tl_fut_amt, days)
    return data, errors, days


def compare_month(year, month):
    label = f'{year}-{month:02d}'
    data, errors, days = fetch_all(fd.Month(year, month, set()))
    diffs, summary = [], []

    for group, sources in OTHERS.items():
        sb = data.get((group, SB))
        for src in sources:
            st = Counter()
            info = {'month': label, 'group': group, 'source': src}
            if sb is None or (group, src) in errors:
                bad = [f'{n}: {errors[(group, n)]}' for n in (SB, src) if (group, n) in errors]
                summary.append(info | {'status': 'not compared - ' + '; '.join(bad)})
                continue
            other = data[(group, src)]
            fields = [f for f in FIELDS[group] if f not in NO_FIELDS.get((group, src), ())]

            def add(d, field, kind, a='', b='', diff='', in_csv=''):
                diffs.append({'date': d.isoformat(), 'group': group, 'source': src,
                              'field': field, 'csv_column': '' if field == '(whole day)'
                              else csv_column(group, field),
                              'sensibull': a, 'other': b, 'diff': diff,
                              'kind': kind, 'in_csv': in_csv})

            for d in days:
                a, b = sb.get(d), other.get(d)
                if a is None and b is None:
                    continue
                if a is None or b is None:
                    gone = SB if a is None else src
                    st[f'missing_in_{"sensibull" if a is None else "source"}'] += 1
                    add(d, '(whole day)', f'missing in {gone}')
                    continue
                st['days_compared'] += 1
                for f in fields:
                    va, vb = a.get(f), b.get(f)
                    if va is None and vb is None:
                        continue
                    vk = value_kind(group, f)
                    if va is None or vb is None:
                        st[f'missing_in_{"sensibull" if va is None else "source"}'] += 1
                        add(d, f, f'missing in {SB if va is None else src}',
                            '' if va is None else key(va, vk), '' if vb is None else key(vb, vk))
                        continue
                    st['values_compared'] += 1
                    ka, kb = key(va, vk), key(vb, vk)
                    if ka == kb:
                        continue
                    kind = 'rounding' if src == 'trendlyne' and abs(kb - ka) <= fd.Decimal('0.05') \
                        else 'mismatch'
                    in_csv = shown(va, vk) != shown(vb, vk)
                    st[kind] += 1
                    st['mismatch_in_csv'] += kind == 'mismatch' and in_csv
                    add(d, f, kind, ka, kb, kb - ka, 'yes' if in_csv else 'no')
            summary.append(info | {'status': 'ok'} | {c: st[c] for c in SUMMARY_COLUMNS[4:]})
    return diffs, summary, len(days)


def months_since_june():
    today = date.today()
    return [(y, m) for y in range(2026, today.year + 1) for m in range(1, 13)
            if (2026, 6) <= (y, m) <= (today.year, today.month)]


def write(path, columns, rows):
    with open(path, 'w', newline='', encoding='utf-8') as fh:
        w = csv.DictWriter(fh, fieldnames=columns, restval='')
        w.writeheader()
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser(description='Compare every non-Sensibull source with Sensibull.')
    ap.add_argument('months', nargs='*', type=fd.parse_month, help='months as YYYY-MM '
                    '(default: June 2026 to this month)')
    ap.add_argument('--out', type=Path, default=HERE / 'fii_dii_data' / 'comparison',
                    help='output folder (default: fii_dii_data/comparison)')
    args = ap.parse_args()
    months = args.months or months_since_june()
    args.out.mkdir(parents=True, exist_ok=True)

    all_diffs, all_summary = [], []
    for year, month in months:
        fd.log(f'{year}-{month:02d}:')
        diffs, summary, n_days = compare_month(year, month)
        all_diffs += diffs
        all_summary += summary
        fd.log(f'  {n_days} trading days, {len(diffs)} differences')

    span = f'{months[0][0]}-{months[0][1]:02d}_to_{months[-1][0]}-{months[-1][1]:02d}'
    diff_path = args.out / f'differences_{span}.csv'
    sum_path = args.out / f'summary_{span}.csv'
    write(diff_path, DIFF_COLUMNS, all_diffs)
    write(sum_path, SUMMARY_COLUMNS, all_summary)

    print(f'{"month":8} {"group":8} {"source":13} {"days":>4} {"values":>6} {"mismatch":>8} '
          f'{"in csv":>6} {"round":>5} {"no sb":>5} {"no src":>6}  status')
    for s in all_summary:
        print(f'{s["month"]:8} {s["group"]:8} {s["source"]:13} '
              + ' '.join(f'{s.get(c, ""):>{w}}' for c, w in zip(SUMMARY_COLUMNS[4:], (4, 6, 8, 6, 5, 5, 6)))
              + f'  {s["status"]}')
    print(f'\n{len(all_diffs)} differences -> {diff_path}\nsummary -> {sum_path}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
