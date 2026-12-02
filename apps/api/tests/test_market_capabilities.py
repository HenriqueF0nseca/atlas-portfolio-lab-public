from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import Cache, Instrument, MarketCloseCoverage, MarketProviderAttempt, Session
from atlas.main import app, provider, requests
from atlas.provider import ProviderAccessError, ProviderQuotaError


def test_provider_attempt_is_scoped_to_listing_and_preserves_previous_coverage(monkeypatch):
    symbol = 'COVERAGE.US'
    other = 'OTHER-COVERAGE.US'
    url = f'/api/v1/instruments/{symbol}'
    params = {'start': '2026-01-01', 'end': '2026-01-02'}
    key = f'eod:{symbol}:2026-01-01:2026-01-02'
    monkeypatch.setattr(provider, 'token', 'fixture')
    requests.clear()

    with Session.begin() as db:
        for listing in (symbol, other):
            db.merge(Instrument(id=listing, name=listing, currency='USD', exchange='US'))

    async def prices(*args):
        return [{'date': '2026-01-02', 'close': '240', 'adjusted_close': '240'}]

    async def quota(*args):
        raise ProviderQuotaError('fixture quota')

    async def access(*args):
        raise ProviderAccessError('fixture access restriction')

    def report(client, listing, category):
        result = client.get(f'/api/v1/instruments/{listing}/data-capabilities')
        assert result.status_code == 200, result.text
        return result.json()['providers'][0]['categories'][category]

    try:
        with TestClient(app) as client:
            monkeypatch.setattr(provider, 'prices', prices)
            assert client.get(f'{url}/prices', params=params).status_code == 200
            observed = report(client, symbol, 'eod')
            assert observed['status'] == 'observed'
            assert observed['last_attempt']['outcome'] == 'available'
            assert observed['coverage']['from'] == '2026-01-02'

            with Session.begin() as db:
                db.get(Cache, key).fetched_at = datetime(2026, 1, 1, tzinfo=timezone.utc).isoformat()

            monkeypatch.setattr(provider, 'prices', quota)
            assert client.get(f'{url}/prices', params=params).json()['stale']
            cached = report(client, symbol, 'eod')
            assert cached['last_attempt']['outcome'] == 'quota'
            assert cached['last_attempt']['using_cache'] is True
            assert cached['coverage'] == observed['coverage']
            assert report(client, other, 'eod')['last_attempt'] is None

            monkeypatch.setattr(provider, 'quote', access)
            assert client.get(f'{url}/quote').status_code != 200
            unavailable = report(client, symbol, 'quote')
            assert unavailable['last_attempt']['outcome'] == 'access'
            assert unavailable['last_attempt']['using_cache'] is False
            assert report(client, other, 'quote')['last_attempt'] is None
    finally:
        with Session.begin() as db:
            db.execute(delete(Cache).where(Cache.key == key))
            for model in (MarketProviderAttempt, MarketCloseCoverage):
                db.execute(delete(model).where(model.instrument_id.in_([symbol, other])))
            db.execute(delete(Instrument).where(Instrument.id.in_([symbol, other])))
