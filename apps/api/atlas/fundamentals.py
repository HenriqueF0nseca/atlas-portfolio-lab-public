"""Normalise fiscal statements and listing facts from the market provider."""
from datetime import date
import re

from .market_prices import optional_decimal


STATEMENTS = {
    'Income_Statement': ('totalRevenue', 'grossProfit', 'operatingIncome', 'ebitda', 'netIncome'),
    'Balance_Sheet': ('totalAssets', 'totalLiab', 'totalStockholderEquity', 'cash'),
    'Cash_Flow': ('totalCashFromOperatingActivities', 'capitalExpenditures', 'freeCashFlow', 'dividendsPaid'),
}


def currency_code(value):
    return value.upper() if isinstance(value, str) and re.fullmatch(r'[A-Za-z]{3}', value) else None


def provider_date(value):
    try:
        return date.fromisoformat(value).isoformat() if isinstance(value, str) else None
    except ValueError:
        return None


def amount(value):
    parsed = optional_decimal(value)
    return format(parsed, 'f') if parsed is not None else None


def listing_class(row):
    category = str(row.get('HomeCategory', '')).strip().casefold()
    kind = str(row.get('Type', '')).strip().casefold()
    if category in {'adr', 'adr primary', 'adr secondary', 'adr preferred'} or kind in {'adr', 'american depositary receipt'}:
        return 'adr'
    if kind in {'ordinary share', 'ordinary shares'} or kind == 'common stock' and category in {
        'domestic', 'domestic primary', 'domestic secondary',
    }:
        return 'ordinary'
    return None


def valuation_metrics(payload):
    highlights = payload.get('Highlights')
    valuation = payload.get('Valuation')
    highlights = highlights if isinstance(highlights, dict) else {}
    valuation = valuation if isinstance(valuation, dict) else {}
    quarter = provider_date(highlights.get('MostRecentQuarter'))
    specifications = (
        ('market_cap', highlights, 'MarketCapitalization', 'snapshot', True),
        ('trailing_pe', valuation, 'TrailingPE', 'ttm', False),
        ('diluted_eps', highlights, 'DilutedEpsTTM', 'ttm', True),
        ('revenue', highlights, 'RevenueTTM', 'ttm', True),
    )
    result = {}
    for name, source, key, period, monetary in specifications:
        value = optional_decimal(source.get(key))
        if value is None or (name in {'market_cap', 'trailing_pe'} and value <= 0):
            continue
        result[name] = {'value': format(value, 'f'), 'period': period, 'reference_quarter': quarter if period == 'ttm' else None,
                        'currency': currency_code(source.get('CurrencyCode')) if monetary else None}
    return result


def fiscal_report(payload):
    financials = payload.get('Financials', {})
    if not isinstance(financials, dict):
        financials = {}
    sections = {}
    for name, fields in STATEMENTS.items():
        document = financials.get(name, {})
        if not isinstance(document, dict):
            continue
        observations = []
        for cadence in ('yearly', 'quarterly'):
            entries = document.get(cadence, {})
            if not isinstance(entries, dict):
                continue
            rows = []
            for key, row in entries.items():
                if not isinstance(row, dict):
                    continue
                period_end = provider_date(row.get('date')) or provider_date(key)
                if period_end:
                    rows.append({'period_end': period_end, 'cadence': cadence, 'filing_date': provider_date(row.get('filing_date')),
                                 'currency': currency_code(row.get('currency_symbol')) or currency_code(document.get('currency_symbol')),
                                 'values': {field: amount(row.get(field)) for field in fields}})
            observations.extend(sorted(rows, key=lambda row: row['period_end'], reverse=True)[:8])
        sections[name] = observations
    general = payload.get('General', {})
    if not isinstance(general, dict):
        general = {}
    identity = {}
    for field, limit in (('Sector', 160), ('Industry', 160), ('Description', 4000)):
        value = general.get(field)
        if isinstance(value, str) and value.strip().casefold() not in {'', 'na', 'n/a', 'none', '-'}:
            identity[field.lower()] = value.strip()[:limit]
    primary = general.get('PrimaryTicker')
    if isinstance(primary, str) and re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}', primary):
        identity['primary_ticker'] = primary
    updated = provider_date(general.get('UpdatedAt'))
    if updated:
        identity['updated_at'] = updated
    related = general.get('Listings', {})
    listings = {}
    for row in related.values() if isinstance(related, dict) else ():
        if not isinstance(row, dict) or not isinstance(row.get('Code'), str) or not isinstance(row.get('Exchange'), str):
            continue
        identifier = row['Code'] + '.' + row['Exchange']
        if re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}', identifier):
            name = row.get('Name')
            listings[identifier] = {'id': identifier, 'name': name if isinstance(name, str) and name else identifier,
                                    'exchange': row['Exchange'], 'classification': listing_class(row)}
    return {'statements': sections, 'identity': identity, 'listing_class': listing_class(general),
            'metrics': valuation_metrics(payload),
            'related_listings': list(listings.values())[:30]}


def earnings_events(rows, symbol, start, end, today):
    events = []
    for row in rows:
        if not isinstance(row, dict) or row.get('code') != symbol:
            continue
        stamp = provider_date(row.get('report_date'))
        if not stamp or not start <= stamp <= end:
            continue
        actual = amount(row.get('actual')) if stamp <= today else None
        estimate = amount(row.get('estimate'))
        events.append({'report_date': stamp, 'period_end': provider_date(row.get('date')), 'actual_eps': actual,
                       'estimated_eps': estimate, 'currency': currency_code(row.get('currency')),
                       'status': 'reported' if actual is not None else 'estimated' if estimate is not None else 'scheduled'})
    return sorted(events, key=lambda row: row['report_date'], reverse=True)
