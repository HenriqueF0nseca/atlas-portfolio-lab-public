from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete, event

from atlas.db import Cache, Instrument, MarketCloseCoverage, Portfolio, Session, Transaction, engine
from atlas.main import app, provider


def test_valuation_reads_do_not_reload_each_trade_after_cache_commits(monkeypatch):
    account, symbol = str(uuid4()), 'PROFILE' + uuid4().hex[:6].upper() + '.US'
    first = date(2026, 1, 2)
    with Session.begin() as db:
        db.add_all([Portfolio(id=account, name='Carga fictícia'), Instrument(
            id=symbol, name='Instrumento fictício', exchange='US', currency='USD')])
        db.flush()
        db.add_all(Transaction(id=str(uuid4()), portfolio_id=account, instrument_id=symbol, side='BUY',
                               date=first + timedelta(days=i % 8), quantity=Decimal(1), currency='USD',
                               price=Decimal(90), fees=Decimal(0)) for i in range(60))

    async def prices(instrument, start, end):
        return [{'date': day.isoformat(), 'close': '100', 'adjusted_close': '100'}
                for day in (first + timedelta(days=i) for i in range(12))
                if start <= day.isoformat() <= end]

    monkeypatch.setattr(provider, 'prices', prices)
    queries = []

    def record(conn, cursor, sql, parameters, context, executemany):
        if 'from transactions' in sql.casefold():
            queries.append(sql)

    event.listen(engine, 'before_cursor_execute', record)
    try:
        with TestClient(app, client=(account, 5000)) as client:
            prefix = f'/api/v1/portfolios/{account}/'
            for route in ('history', 'allocation-contributions'):
                queries.clear()
                result = client.get(prefix + route + '?start=2026-01-02&end=2026-01-12').raise_for_status().json()
                assert len(queries) <= 3, f'{route}: {len(queries)} queries to transactions'
                if route == 'history':
                    assert Decimal(result['data'][-1]['value']) == 6000
    finally:
        event.remove(engine, 'before_cursor_execute', record)
        with Session.begin() as db:
            db.execute(delete(MarketCloseCoverage).where(MarketCloseCoverage.instrument_id == symbol))
            db.execute(delete(Cache).where(Cache.key.startswith(f'eod:{symbol}:', autoescape=True)))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))
            db.execute(delete(Instrument).where(Instrument.id == symbol))
