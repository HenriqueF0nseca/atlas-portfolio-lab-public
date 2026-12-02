from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from atlas.main import app, db_session


def test_health_distinguishes_unavailable_postgresql_without_connection_details(monkeypatch):
    class Offline:
        def execute(self, statement):
            raise OperationalError('SELECT 1', {}, RuntimeError('private database hostname'))

    monkeypatch.setitem(app.dependency_overrides, db_session, lambda: Offline())
    with TestClient(app, client=('readiness-test', 5000)) as client:
        result = client.get('/api/v1/health')
    assert result.status_code == 503
    assert result.json() == {'status': 'unavailable', 'code': 'database_unavailable'}


def test_openapi_matches_status_and_validation_envelopes():
    paths = app.openapi()['paths']
    health = paths['/api/v1/health']['get']['responses']
    assert health['503']['content']['application/json']['schema'] == {
        '$ref': '#/components/schemas/HealthUnavailable',
    }
    transactions = paths['/api/v1/portfolios/{pid}/transactions/page']['get']['responses']
    assert transactions['422']['content']['application/json']['schema'] == {
        '$ref': '#/components/schemas/RequestError',
    }
