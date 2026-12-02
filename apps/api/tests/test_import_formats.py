from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text

from atlas.db import Session
from atlas.main import app


def test_csv_format_is_durable_and_validates_mapping():
    signature = uuid4().hex + uuid4().hex
    path = f'/api/v1/import-formats/csv/{signature}'
    config = {'column_count': 7, 'decimal': ',', 'mapping': dict(zip(
        ('instrument_id', 'date', 'side', 'quantity', 'price', 'currency', 'fees'), range(7),
    ))}
    with TestClient(app, client=(signature, 5000)) as client:
        try:
            assert client.get(path).raise_for_status().json() is None
            assert client.put(path, json=config).raise_for_status().json() == config
            bad = {**config, 'mapping': {**config['mapping'], 'fees': 5}}
            assert client.put(path, json=bad).status_code == 422
            assert client.get(path).raise_for_status().json() == config
            changed = {**config, 'decimal': '.'}
            assert client.put(path, json=changed).raise_for_status().json() == changed
        finally:
            with Session.begin() as db:
                if db.execute(text("SELECT to_regclass('csv_import_formats')")).scalar():
                    db.execute(text('DELETE FROM csv_import_formats WHERE signature=:signature'), {'signature': signature})
