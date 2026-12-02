from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from atlas.dividends import dividend_events, dividend_issuers, event_key, reconcile_dividends


def test_share_classes_and_adrs_group_by_confirmed_issuer_only():
    listings = {
        'ACME.US': {'name': 'Acme', 'isin': 'US0000000001', 'type': 'Common Stock'},
        'ACME.ADR': {'name': 'Acme ADR', 'isin': 'US0000000002', 'type': 'Common Stock'},
        'ACME.DE': {'name': 'Acme', 'isin': 'US0000000001', 'type': 'Common Stock'},
        'ACME.FUND': {'name': 'Acme Fund', 'isin': 'US0000000003', 'type': 'ETF'},
        'LOOKALIKE.US': {'name': 'Acme', 'isin': None, 'type': None},
    }
    cik = {'ACME.US': 'sec-cik:123', 'ACME.ADR': 'sec-cik:123', 'ACME.FUND': 'sec-cik:123'}
    groups = dividend_issuers(listings, cik)
    assert {groups[symbol]['key'] for symbol in ('ACME.US', 'ACME.ADR', 'ACME.DE')} == {'sec-cik:123'}
    assert groups['ACME.FUND']['key'] == 'isin:US0000000003'
    assert groups['LOOKALIKE.US']['key'] == 'listing:LOOKALIKE.US'


def test_entitlement_reference_and_gross_difference_use_original_currency():
    buy = SimpleNamespace(id='buy', portfolio_id='demo', instrument_id='ACME.US', side='BUY', date=date(2026, 1, 2),
                          quantity=Decimal('2'), price=Decimal('10'), fees=Decimal(0), currency='USD')
    raw = {'date': '2026-02-01', 'payment_date': '2026-02-15', 'amount_per_share': '2', 'currency': 'USD'}
    [estimated] = dividend_events([buy], 'ACME.US', [raw])
    assert estimated['quantity'] == '2' and estimated['eligible_as_of'] == '2026-01-31'
    payment = {'id': 'pay', 'portfolio_id': 'demo', 'payment_date': '2026-02-15', 'currency': 'USD',
               'received_amount': '3', 'withheld_tax': '0.5'}
    [comparable], _ = reconcile_dividends([estimated], [payment])
    assert comparable['received_amount'] == '3'
    assert comparable['gross_difference'] == '-0.5'
    [unknown_tax], _ = reconcile_dividends([estimated], [{**payment, 'withheld_tax': None}])
    assert unknown_tax['gross_difference'] is None
    [different_units], _ = reconcile_dividends([estimated], [{**payment, 'currency': 'EUR'}], {'pay': event_key(raw)})
    assert different_units['gross_difference'] is None
