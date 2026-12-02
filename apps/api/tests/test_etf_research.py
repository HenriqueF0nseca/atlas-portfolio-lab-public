from decimal import Decimal

from atlas.etf_research import compare_holdings, fund_terms, holdings_weights


def test_expenses_keep_different_provider_units_and_confirmed_share_class():
    assert fund_terms({'Ongoing_Charge': '0.14', 'Date_Ongoing_Charge': '2026-03-31'}, 'IE00BK5BQT80')['expense'] == {
        'type': 'OCF', 'percent': '0.14', 'effective_on': '2026-03-31', 'source': 'EODHD',
    }
    other = fund_terms({'NetExpenseRatio': '0.00095', 'Dividend_Paying_Frequency': 'Quarterly'}, None)
    assert other['expense']['percent'] == '0.09500'
    assert other['distribution']['type'] == 'distributing'
    assert fund_terms({'Yield': '0'}, None)['distribution'] is None


def test_snapshot_diff_and_tolerance_use_decimal_weights():
    before = holdings_weights([{'ticker': 'A.US', 'weight': '60'}, {'ticker': 'B.US', 'weight': '40.075'}])
    after = holdings_weights([{'ticker': 'A.US', 'weight': '50'}, {'ticker': 'C.US', 'weight': '50'}])
    assert holdings_weights([{'ticker': 'A.US', 'weight': '100.11'}]) is None
    assert {(row['ticker'], row['status'], row['change']) for row in compare_holdings(before, after)} == {
        ('A.US', 'changed', Decimal('-10')), ('B.US', 'removed', Decimal('-40.075')), ('C.US', 'added', Decimal('50')),
    }

def test_etf_overlap_uses_only_the_two_reported_observations():
    from fastapi.testclient import TestClient
    from atlas.main import app
    from atlas.db import Session

    client = TestClient(app, client=('etf-overlap-test', 5000))
    from datetime import date, datetime, timezone
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import EtfSnapshot, Instrument

    token = uuid4().hex[:8].upper()
    left, right = f'LEFT{token}.US', f'RIGHT{token}.US'
    dates = date(2026, 1, 10), date(2026, 2, 10)
    with Session.begin() as db:
        for symbol, day, holdings in (
            (left, dates[0], (('FIRST.US', '20'), ('SECOND.US', '40'), ('LEFT-ONLY.US', '10'))),
            (right, dates[1], (('FIRST.US', '30'), ('SECOND.US', '10'), ('RIGHT-ONLY.US', '55'))),
        ):
            db.add(Instrument(id=symbol, name='ETF fictício', currency='USD', exchange='US'))
            db.flush()
            db.add(EtfSnapshot(instrument_id=symbol, observed_on=day, fetched_at=datetime.now(timezone.utc),
                               profile={'kind': 'ETF', 'holdings': [{'ticker': ticker, 'weight': weight}
                                                                    for ticker, weight in holdings]}))
    query = {'left': left, 'right': right, 'left_on': dates[0].isoformat(), 'right_on': dates[1].isoformat()}
    path = '/api/v1/instruments/etf-overlap'
    try:
        report = client.get(path, params=query).raise_for_status().json()
        assert report['source'] == 'EODHD' and report['overlap'] == '30'
        assert [(row['ticker'], row['left'], row['right'], row['common']) for row in report['data']] == [
            ('FIRST.US', '20', '30', '20'), ('SECOND.US', '40', '10', '10'),
        ]
        assert [(item['observed_on'], item['reported'], item['unclassified']) for item in report['coverage']] == [
            ('2026-01-10', '70', '30'), ('2026-02-10', '95', '5'),
        ]
        assert client.get(path, params={**query, 'right_on': dates[0].isoformat()}).status_code == 404
        assert client.get(path, params={**query, 'right': left}).status_code == 422
        holdings_path = f'/api/v1/instruments/{left}/etf-holdings'
        holds = client.get(holdings_path, params={'observed_on': dates[0], 'limit': 1}).raise_for_status().json()
        assert holds['data'] == [{'ticker': 'SECOND.US', 'name': None, 'weight': '40'}]
        assert (holds['known_weight'], holds['unclassified'], holds['next_offset']) == ('70', '30', 1)
        second = client.get(holdings_path, params={'observed_on': dates[0], 'offset': 1}).raise_for_status().json()
        assert [row['ticker'] for row in second['data']] == ['FIRST.US', 'LEFT-ONLY.US']
        assert second['next_offset'] is None
        assert client.get(holdings_path, params={'observed_on': dates[1]}).status_code == 404
    finally:
        with Session.begin() as db:
            db.execute(delete(EtfSnapshot).where(EtfSnapshot.instrument_id.in_([left, right])))
            db.execute(delete(Instrument).where(Instrument.id.in_([left, right])))
