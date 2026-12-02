import asyncio
from datetime import date
from threading import Event

from fastapi.testclient import TestClient

from atlas import market_refresh
from atlas.db import engine
from atlas.provider import ProviderAccessError, ProviderError


def test_exclusive_refresh_uses_separate_postgres_connections():
    with market_refresh.refresh_lease(engine) as acquired:
        assert acquired
        with market_refresh.refresh_lease(engine) as other:
            assert not other
    with market_refresh.refresh_lease(engine) as available:
        assert available


def test_refresh_round_uses_completed_days_and_continues_after_provider_failure(monkeypatch):
    calls = []
    monkeypatch.setattr(market_refresh, 'refresh_symbols', lambda db: ['A.US', 'B.US', 'C.XETRA'])

    async def security(db, symbol, start, end):
        calls.append((symbol, start, end))
        if symbol == 'A.US':
            raise ProviderAccessError('Acesso fictício recusado')

    async def currencies(db, start, end):
        calls.append(('fx', start, end))
        raise ProviderError('Falha temporária fictícia')

    runner = market_refresh.MarketRefresh(security, [currencies], batch_size=2)
    first = asyncio.run(runner.run_cycle(date(2026, 11, 20)))
    second = asyncio.run(runner.run_cycle(date(2026, 11, 20)))
    assert first == {'attempted': 3, 'completed': 1, 'failed': 2}
    assert second == {'attempted': 2, 'completed': 1, 'failed': 1}
    assert [symbol for symbol, _, _ in calls] == ['A.US', 'B.US', 'fx', 'C.XETRA', 'fx']
    assert all((start, end) == (date(2026, 11, 12), date(2026, 11, 19)) for _, start, end in calls)


def test_api_starts_and_cancels_refresh_when_configured(monkeypatch):
    from atlas.main import app

    started, stopped = Event(), Event()

    async def run(self, interval):
        assert interval == 1800
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setenv('ATLAS_MARKET_REFRESH_SECONDS', '1800')
    monkeypatch.setattr(market_refresh.MarketRefresh, 'run', run)
    with TestClient(app):
        assert started.wait(timeout=2)
    assert stopped.is_set()
