"""NIFTY and BANKNIFTY options from Angel One's public contract list. This needs no login.

The full list takes about 9 seconds to load, so today's options are kept in data/options.json. Only
the first use on each day is slow.
"""
import json
from dataclasses import asdict

from core import Contract, now_ist
from odin_form import INDEX_NAMES, SETTINGS, FormError

CACHE = SETTINGS.with_name('options.json')


def _load_full_list():
    from prices import MASTER_CACHE, load_instrument_master, read_contracts
    return read_contracts(load_instrument_master(MASTER_CACHE), now_ist().date())


def todays_options(cache=None):
    """Today's options, as {label: Contract}."""
    cache, today = cache or CACHE, now_ist().date().isoformat()
    try:
        saved = json.loads(cache.read_text(encoding='utf-8'))
        if saved['day'] == today:
            return {row['label']: Contract(**row) for row in saved['options']}
    except (OSError, ValueError, KeyError, TypeError):
        pass  # Missing or damaged: make it again.
    print('Loading the contract list. Only the first time each day is this slow...', flush=True)
    try:
        options = [contract for contract in _load_full_list().values()
                   if contract.name in INDEX_NAMES and contract.label.endswith((' CE', ' PE'))]
    except (OSError, RuntimeError) as error:  # requests' own errors are OSErrors
        raise FormError(f'The contract list could not be loaded ({type(error).__name__}).') from None
    new = cache.with_suffix('.new')
    new.write_text(json.dumps({'day': today, 'options': [asdict(each) for each in options]}),
                   encoding='utf-8')
    new.replace(cache)
    return {contract.label: contract for contract in options}


def find_option(options, symbol, expiry, strike, option):
    label = f'{symbol} {expiry[:2]} {expiry[2:5]} {expiry[5:]} {strike} {option}'
    contract = options.get(label)
    if not contract:
        raise FormError(f'{label} is not a known contract.')
    return contract
