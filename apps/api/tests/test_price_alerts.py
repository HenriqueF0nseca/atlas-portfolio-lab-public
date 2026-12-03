from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import text

from atlas.db import engine, seed
from atlas.main import app
from atlas import price_alerts


def test_price_alert_quote_status_distinguishes_session_states():
    stamp = datetime(2026, 2, 2, 13, tzinfo=timezone.utc)
    assert price_alerts.quote_status({}, {'status': 'unknown'}, None) == 'unavailable'
    assert price_alerts.quote_status({}, {'status': 'unknown'}, stamp) == 'no_confirmed_session'
    assert price_alerts.quote_status({}, {'status': 'closed', 'quote_state': 'at_close'}, stamp) == 'last_close'
    assert price_alerts.quote_status({}, {'status': 'open', 'opens_at': stamp.replace(hour=14)}, stamp) == 'delayed'
    assert price_alerts.quote_status({}, {'status': 'open', 'opens_at': stamp}, stamp) == 'available'


def test_price_alerts_compare_decimals_only_with_usable_quotes(monkeypatch):
    seed()
    route = '/api/v1/price-alerts/AMD.US'
    def session(*args):
        return {'status': 'open'}
    async def quote(*args):
        return {'data': [{'price': '12.12345677', 'as_of': datetime.now(timezone.utc).isoformat()}], 'source': 'fixture'}
    async def stale(*args):
        return {**await quote(), 'stale': True}
    async def missing(*args):
        return {'data': [], 'source': 'fixture'}
    monkeypatch.setattr(price_alerts, 'market_session', session)
    monkeypatch.setattr(price_alerts, 'recorded_quote', quote)
    try:
        with TestClient(app) as client:
            assert client.get(route).json()['alerts'] == []
            assert client.put(route + '/above', json={'threshold': '12.12345678'}).status_code == 200
            assert client.put(route + '/below', json={'threshold': '12.12345677'}).status_code == 200
            fresh = client.get(route + '/check').raise_for_status().json()
            assert fresh['status'] == 'available'
            assert {row['direction']: row['met'] for row in fresh['alerts']} == {'above': False, 'below': True}
            monitor = client.get('/api/v1/price-alerts/monitor').raise_for_status().json()
            assert monitor['data'] == [{'symbol': 'AMD.US', **fresh, 'observation': monitor['data'][0]['observation']}]
            assert monitor['next_after'] is None
            monkeypatch.setattr(price_alerts, 'recorded_quote', stale)
            delayed = client.get(route + '/check').raise_for_status().json()
            assert delayed['status'] == 'delayed'
            assert all(row['met'] is None for row in delayed['alerts'])
            monkeypatch.setattr(price_alerts, 'recorded_quote', missing)
            assert client.get(route + '/check').json()['status'] == 'unavailable'
            assert client.delete(route + '/above').status_code == 204
            assert [row['direction'] for row in client.get(route).json()['alerts']] == ['below']
    finally:
        with engine.begin() as connection:
            connection.execute(text("DELETE FROM price_alerts WHERE instrument_id = 'AMD.US'"))
