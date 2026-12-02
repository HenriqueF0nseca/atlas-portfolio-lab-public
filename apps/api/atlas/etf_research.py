from decimal import Decimal

from .fundamentals import provider_date
from .market_prices import optional_decimal


WEIGHT_LIMIT = Decimal('100.1')
ISSUER_POLICIES = {
    'IE00BK5BQT80': ('accumulating', 'https://www.vanguard.co.uk/professional/product/etf/equity/9679/ftse-all-world-ucits'),
    'IE00B3RBWM25': ('distributing', 'https://www.vanguard.co.uk/professional/product/etf/equity/9505/IE00B3RBWM25'),
}


def fund_terms(data, isin):
    ongoing, net = map(optional_decimal, (data.get('Ongoing_Charge'), data.get('NetExpenseRatio')))
    expense = None
    if ongoing is not None and 0 <= ongoing <= 100:
        expense = {'type': 'OCF', 'percent': format(ongoing, 'f'), 'source': 'EODHD',
                   'effective_on': provider_date(data.get('Date_Ongoing_Charge'))}
    elif net is not None and 0 <= net <= 1:
        expense = {'type': 'Rácio líquido', 'percent': format(net * 100, 'f'), 'source': 'EODHD', 'effective_on': None}
    distribution = None
    if isin in ISSUER_POLICIES:
        policy, source_url = ISSUER_POLICIES[isin]
        distribution = {'type': policy, 'source': 'Vanguard', 'url': source_url}
    elif str(data.get('Dividend_Paying_Frequency', '')).strip().casefold() in {
        'monthly', 'quarterly', 'semi-annual', 'semi-annually', 'annual', 'annually',
    }:
        distribution = {'type': 'distributing', 'source': 'EODHD'}
    index = data.get('Index_Name')
    return {'expense': expense, 'distribution': distribution,
            'index': index.strip() if isinstance(index, str) and index.strip().casefold() not in {'', 'na', 'n/a'} else None}


def holdings_weights(rows):
    weights = {}
    for row in rows:
        value = optional_decimal(row.get('weight'))
        ticker = row.get('ticker')
        if not ticker or ticker in weights or value is None or value < 0:
            return None
        weights[ticker] = value
    return weights if sum(weights.values(), Decimal(0)) <= WEIGHT_LIMIT else None


def compare_holdings(before, after):
    changes = []
    for ticker in sorted(before.keys() | after.keys()):
        old, new = before.get(ticker, Decimal(0)), after.get(ticker, Decimal(0))
        if old == new:
            continue
        changes.append({'ticker': ticker, 'before': old, 'after': new, 'change': new - old,
                        'status': 'added' if ticker not in before else 'removed' if ticker not in after else 'changed'})
    return sorted(changes, key=lambda row: (-abs(row['change']), row['ticker']))


def overlapping_holdings(left, right):
    rows = []
    for ticker in left.keys() & right.keys():
        common = min(left[ticker], right[ticker])
        if common > 0:
            rows.append({'ticker': ticker, 'left': left[ticker], 'right': right[ticker], 'common': common})
    return sorted(rows, key=lambda row: (-row['common'], row['ticker']))
