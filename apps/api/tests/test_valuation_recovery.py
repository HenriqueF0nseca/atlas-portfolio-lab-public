from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient

from atlas import market_services
from atlas.db import Cache, Instrument, Portfolio, Session, Transaction
from atlas.main import app
from atlas.provider import ProviderError


def test_recovery_without_snapshot_uses_cached_prices_and_dated_ecb_rates(monkeypatch):
    account = str(uuid4())
    known, missing, sold = [uuid4().hex[:8].upper() + '.US' for _ in range(3)]
    today = date.today()
    first = today - timedelta(days=10)
    yesterday = today - timedelta(days=1)
    fetched = datetime.now(timezone.utc).isoformat()

    async def unavailable(*args, **kwargs):
        raise ProviderError('Offline')

    async def rates(unit, start, end):
        assert unit == 'USD'
        return [{'date': yesterday.isoformat(), 'close': '1.25'}]

    monkeypatch.setattr(market_services.provider, 'prices', unavailable)
    monkeypatch.setattr(market_services.provider, 'splits', unavailable)
    monkeypatch.setattr(market_services, 'reference_rates', rates)
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Teste de recuperação'))
        for symbol in (known, missing, sold):
            db.add(Instrument(id=symbol, name='Ativo fictício', currency='USD', exchange='US'))
        db.flush()
        for symbol, side, day in [(known, 'BUY', first), (missing, 'BUY', first), (sold, 'BUY', first),
                                  (sold, 'SELL', yesterday)]:
            db.add(Transaction(id=str(uuid4()), portfolio_id=account, instrument_id=symbol, date=day,
                               side=side, quantity=Decimal('2'), price=Decimal('15'), fees=0, currency='USD'))
        db.add(Cache(key=f'eod:{known}:{first}:{yesterday}', fetched_at=fetched, payload={
            'source': 'EODHD', 'data': [{'date': yesterday.isoformat(), 'close': '25', 'adjusted_close': '22'}]}))
        db.add(Cache(key=f'splits:v2:{known}:{first}:{today}', fetched_at=fetched, payload={
            'source': 'EODHD', 'data': [{'date': (today - timedelta(days=2)).isoformat(), 'new': '2', 'old': '1'}]}))
    with TestClient(app, client=(account, 5000)) as client:
        root = f'/api/v1/portfolios/{account}'
        assert client.get(root + '/saved-valuation?currency=EUR').json() is None
        response = client.get(root + '/recovered-valuation?currency=EUR')
        assert response.status_code == 200, response.text
        report = response.json()
        assert report['partial'] and Decimal(report['value']) == Decimal('80')
        assert report['positions'][0]['instrument'] == known
        assert report['positions'][0]['fx']['date'] == yesterday.isoformat()
        assert [item['instrument'] for item in report['missing']] == [missing]
        assert client.get(root + '/saved-valuation?currency=EUR').json() is None
        with Session.begin() as db:
            db.add(Cache(key='quote:' + missing, fetched_at=fetched, payload={'source': 'EODHD',
                'data': [{'as_of': fetched, 'price': '10'}]}))
        all_marks = client.get(root + '/recovered-valuation?currency=USD').raise_for_status().json()
        assert not all_marks['partial'] and Decimal(all_marks['value']) == Decimal('120')
        assert missing in all_marks['unverified_splits']
        assert client.get('/api/v1/portfolios/unknown/recovered-valuation').status_code == 404


def test_euro_conversion_can_use_ecb_after_primary_refusal(monkeypatch):
    import asyncio
    from atlas.ecb_fx import SOURCE
    from atlas.engine import FxLookup

    async def unavailable(*args, **kwargs):
        raise ProviderError('Offline')

    async def rates(unit, start, end):
        return [{'date': end.isoformat(), 'close': '1.25'}]

    monkeypatch.setattr(market_services, 'get_prices', unavailable)
    monkeypatch.setattr(market_services, 'reference_rates', rates)
    day = date(2025, 8, 15)
    with Session() as db:
        fx, provenance = asyncio.run(market_services.daily_fx(db, {'USD'}, 'EUR', day, day))
    assert provenance[0]['source'] == SOURCE
    assert FxLookup(fx).quote(day, 'USD', 'EUR').convert(Decimal('100'), 'EUR') == Decimal('80')
