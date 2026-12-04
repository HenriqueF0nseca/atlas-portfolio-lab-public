import asyncio
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace

import pytest

from atlas import dividend_routes
from atlas.dividend_notices import projection_notice
from atlas.provider import ProviderError
from atlas.report_contracts import DividendProjectionReport


MONRO = SimpleNamespace(id='MNRO.US', name='Monro, Inc.', isin='US6102361010')


def test_suspension_respects_instrument_identity_and_publication_date():
    start = date(2026, 1, 1)
    assert projection_notice(MONRO, start, date(2026, 11, 22)) is None
    notice = projection_notice(MONRO, start, date(2026, 11, 23))
    assert notice['source_reference'] == '0001193125-26-471010'
    assert notice['source_url'].startswith('https://www.sec.gov/Archives/edgar/')
    other = SimpleNamespace(**{**vars(MONRO), 'isin': 'US0000000001'})
    assert projection_notice(other, start, date(2026, 11, 24)) is None
    without_isin = SimpleNamespace(**{**vars(MONRO), 'isin': None})
    assert projection_notice(without_isin, start, date(2026, 11, 24)) == notice


def test_cancelled_strc_payment_uses_the_effective_filing_and_explicit_payment_date():
    preferred = SimpleNamespace(id='STRC.US', name='Strategy Variable Rate Preferred', isin='US5949724083')
    start = date(2026, 1, 1)
    assert projection_notice(preferred, start, date(2026, 10, 31)) is None
    notice = projection_notice(preferred, start, date(2026, 11, 2))
    assert notice['source_reference'] == '0001193125-26-437776'
    assert notice['action'] == 'schedule_changed'
    assert notice['cancelled_payment_date'] == date(2026, 11, 15)
    assert notice['cancelled_declared_on'] == date(2026, 9, 30)
    assert projection_notice(preferred, date(2026, 11, 1), date(2027, 11, 1)) is None


@pytest.mark.parametrize(('symbol', 'isin', 'day', 'reference'), [
    ('ABR.US', 'US0389231087', date(2026, 10, 30), '0001253986-26-000062'),
    ('TSQ.US', 'US8922311019', date(2026, 11, 4), '0001628280-26-069760'),
])
def test_additional_suspensions_only_apply_to_the_identified_share_class(symbol, isin, day, reference):
    stock = SimpleNamespace(id=symbol, name='Listing', isin=isin)
    start = date(2026, 1, 1)
    assert projection_notice(stock, start, day - timedelta(days=1)) is None
    notice = projection_notice(stock, start, day)
    assert notice['action'] == 'suspended' and notice['source_reference'] == reference
    assert notice['cancelled_payment_date'] is None
    stock.isin = 'US0000000001'
    assert projection_notice(stock, start, day) is None


@pytest.mark.parametrize('provider_outage', [False, True])
def test_official_suspension_excludes_projections_with_or_without_vendor_data(monkeypatch, provider_outage):
    class Today(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 4)

    async def splits(*args):
        return []

    async def outage(*args, **kwargs):
        raise ProviderError('Fornecedor indisponível.')

    async def observed(*args, **kwargs):
        if provider_outage:
            await outage()
        return [{'date': '2026-09-01', 'payment_date': '2026-09-15', 'adjusted_per_share': '0.28',
                 'currency': 'USD', 'period': 'Quarterly', 'distribution_type': 'regular'}], False

    timeline = SimpleNamespace(active=lambda symbol, end: symbol, previous={})
    holding = SimpleNamespace(instrument_id=MONRO.id, date=date(2026, 1, 2))
    db = SimpleNamespace(get=lambda model, key: MONRO)
    monkeypatch.setattr(dividend_routes, 'date', Today)
    monkeypatch.setattr(dividend_routes, 'portfolio', lambda *args: None)
    monkeypatch.setattr(dividend_routes, 'valuation_trades', lambda *args: [holding])
    monkeypatch.setattr(dividend_routes, 'split_schedule', splits)
    monkeypatch.setattr(dividend_routes, 'listing_history', lambda db: timeline)
    monkeypatch.setattr(dividend_routes, 'positions', lambda *args, **kwargs: {MONRO.id: {'quantity': Decimal(2)}})
    monkeypatch.setattr(dividend_routes, 'cached', outage)
    monkeypatch.setattr(dividend_routes, 'listing_dividends', observed)

    report = DividendProjectionReport.model_validate(
        asyncio.run(dividend_routes.dividend_projection('demo', db, 1, Decimal(0), Decimal(0)))
    )
    assert report.data == []
    assert report.issuer_notices[0].instrument == MONRO.id
    assert report.scenario.excluded == {MONRO.id: 'issuer_suspension'}
