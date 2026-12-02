from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import ManualAsset, ManualValuation, Session
from atlas.main import app


def test_manual_wealth_uses_only_dated_observations_and_separates_debt_and_currencies():
    root = '/api/v1/manual-wealth'
    ids = []
    try:
        with TestClient(app, client=(str(uuid4()), 5000)) as client:
            for label, kind, currency in [('Imóvel fictício', 'real_estate', 'EUR'), ('Dívida fictícia', 'liability', 'EUR'),
                                          ('Ativo de teste', 'private_asset', 'USD')]:
                identifier = str(uuid4())
                result = client.post(root + '/assets', json={'id': identifier, 'name': label, 'kind': kind, 'currency': currency})
                ids.append(identifier)
                assert result.status_code == 201
            for identifier, day, amount in [(ids[0], '2026-02-01', '150'), (ids[0], '2026-04-01', '180'),
                                            (ids[1], '2026-01-01', '60')]:
                path = root + f'/assets/{identifier}/valuations/{day}'
                assert client.put(path, json={'amount': amount}).status_code == 200
                assert client.put(path, json={'amount': amount}).status_code == 200
            result = client.get(root + '?as_of=2026-03-01').raise_for_status().json()
            values = {row['id']: row['valuation'] for row in result['assets']}
            assert values[ids[0]]['source'] == 'manual' and values[ids[0]]['date'] == '2026-02-01'
            assert values[ids[2]] is None
            assert Decimal(result['totals']['EUR']['net']) == 90
            assert result['totals']['USD']['missing'] == 1
            assert result['totals']['USD']['net'] is None
            assert client.put(root + f'/assets/{uuid4()}/valuations/2026-01-01', json={'amount': '5'}).status_code == 404
    finally:
        with Session.begin() as db:
            db.execute(delete(ManualValuation).where(ManualValuation.asset_id.in_(ids)))
            db.execute(delete(ManualAsset).where(ManualAsset.id.in_(ids)))
