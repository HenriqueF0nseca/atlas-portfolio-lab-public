"""Integration tests require an isolated migrated PostgreSQL database."""
from concurrent.futures import ThreadPoolExecutor
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from atlas.main import app, requests
from atlas.db import Session, Transaction, seed
client=TestClient(app)


@pytest.fixture(autouse=True)
def isolate_rate_limit():
    requests.clear()
    yield
    requests.clear()


def parallel_writes(method, path, first, second):
    def write(request):
        index, body = request
        with TestClient(app, client=(f'parallel-{index}', 5000)) as concurrent_client:
            return concurrent_client.request(method, path, json=body)

    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(write, enumerate((first, second))))


def test_seed_idempotent():
    seed();seed()
    with Session() as db:
        rows=list(db.scalars(select(Transaction)))
        assert len(rows)==1
        assert str(rows[0].price)=='223.47000000' and rows[0].is_demo


def test_positions_expose_decimal_average_cost():
    from decimal import Decimal

    seed()
    response = client.get('/api/v1/portfolios/demo/positions', params={'as_of': '2026-01-02'})
    assert response.status_code == 200, response.text
    position = response.json()['AMD.US']
    assert isinstance(position['average_cost'], str)
    assert Decimal(position['average_cost']) == Decimal('223.47')


def test_clear_selected_market_cache_preserves_ledger_and_other_cache():
    from datetime import datetime, timezone
    from atlas.db import Cache

    keys = ('search:v2:cleanup-fixture', 'quote:CLEANUP.US')
    seed()
    try:
        with Session() as db:
            for key in keys:
                db.merge(Cache(key=key, payload={'data': [], 'source': 'EODHD'},
                               fetched_at=datetime.now(timezone.utc).isoformat()))
            db.commit()
        assert client.get('/api/v1/market-cache').json()['categories'][0]['rows'] >= 1
        assert client.delete('/api/v1/market-cache/ledger').status_code == 422
        assert client.delete('/api/v1/market-cache/search').json()['deleted'] >= 1
        with Session() as db:
            assert db.get(Cache, keys[0]) is None and db.get(Cache, keys[1]) is not None
            assert db.scalar(select(Transaction).where(Transaction.is_demo)).instrument_id == 'AMD.US'
    finally:
        with Session() as db:
            for key in keys:
                row = db.get(Cache, key)
                if row:
                    db.delete(row)
            db.commit()


def test_listing_currency_mismatch_is_rejected_before_caching(monkeypatch):
    from atlas.db import Cache
    from atlas.main import provider

    async def mismatched(symbol, start, end):
        return [{'date': start, 'close': '240', 'adjusted_close': '240', 'currency': 'EUR'}]

    seed()
    monkeypatch.setattr(provider, 'prices', mismatched)
    result = client.get('/api/v1/instruments/AMD.US/prices?start=2026-01-07&end=2026-01-08')
    assert result.status_code == 503 and result.json()['code'] == 'invalid_data'
    assert 'moeda' in result.json()['detail']
    with Session() as db:
        assert db.get(Cache, 'eod:AMD.US:2026-01-07:2026-01-08') is None


def test_last_complete_valuation_survives_provider_failure(monkeypatch):
    from datetime import date
    from decimal import Decimal
    from atlas import valuation_routes
    from atlas.provider import ProviderError

    seed()
    today = date.today().isoformat()

    async def closes(db, symbol, start, end):
        return {'data': [{'date': '2026-01-02', 'close': '230', 'adjusted_close': '230'},
                         {'date': today, 'close': '250.50', 'adjusted_close': '250.50'}],
                'source': 'EODHD', 'stale': False}

    async def unavailable(*args):
        raise ProviderError('Fornecedor indisponível.')

    path = '/api/v1/portfolios/demo'
    monkeypatch.setattr(valuation_routes, 'get_prices', closes)
    history = client.get(path + '/history?start=' + today)
    assert history.status_code == 200, history.text
    last = history.json()['data'][-1]
    monkeypatch.setattr(valuation_routes, 'get_prices', unavailable)
    outage = client.get(path + '/history?start=' + today)
    assert outage.status_code == 503 and 'AMD.US' in outage.json()['detail']
    snapshot = client.get(path + '/saved-valuation?currency=USD').json()
    assert snapshot['as_of'] == last['date'] == today
    assert Decimal(snapshot['value']) == Decimal(last['value']) == Decimal('250.50')
    assert client.get(path + '/saved-valuation?currency=GBP').json() is None


def test_price_outage_uses_only_valid_saved_closes_for_the_same_listing(monkeypatch):
    import asyncio
    from datetime import date, datetime, timedelta, timezone
    from uuid import uuid4
    from atlas.db import Cache, Instrument
    from atlas.market_services import get_prices, provider
    from atlas.provider import ProviderError

    symbol = 'CACHE' + uuid4().hex[:8].upper() + '.US'
    prefix = f'eod:{symbol}:'
    fetched = datetime.now(timezone.utc)
    closes = [{'date': day, 'close': price, 'adjusted_close': price, 'currency': 'USD'}
              for day, price in [('2026-01-02', '100'), ('2026-01-05', '105'), ('2026-01-06', '106')]]

    async def unavailable(*args):
        raise ProviderError('Fornecedor indisponível.')

    monkeypatch.setattr(provider, 'prices', unavailable)
    with Session() as db:
        db.add(Instrument(id=symbol, name='Teste de cache', exchange='US', currency='USD'))
        db.add(Cache(key=prefix + '2026-01-02:2026-01-06',
                     payload={'source': 'EODHD', 'data': closes}, fetched_at=(fetched - timedelta(days=2)).isoformat()))
        db.add(Cache(key=prefix + '2026-01-01:2026-01-07',
                     payload={'source': 'EODHD', 'data': [{**closes[0], 'currency': 'EUR'}]}, fetched_at=fetched.isoformat()))
        db.commit()
        complete = asyncio.run(get_prices(db, symbol, date(2026, 1, 5), date(2026, 1, 6)))
        assert [row['close'] for row in complete['data']] == ['105', '106']
        assert complete['stale'] and complete['cached']
        with pytest.raises(ProviderError):
            asyncio.run(get_prices(db, symbol, date(2026, 1, 1), date(2026, 1, 8)))

    path = f'/api/v1/instruments/{symbol}/prices'
    partial = client.get(path, params={'start': '2026-01-01', 'end': '2026-01-08'}).json()
    assert partial['as_of'] == '2026-01-06'
    assert partial['coverage']['partial'] and partial['cached'] and partial['stale']
    assert [row['close'] for row in partial['data']] == ['100', '105', '106']
    missing = client.get(path, params={'start': '2026-01-09', 'end': '2026-01-10'})
    assert missing.status_code == 503


def test_import_size_limit_precedes_json_and_row_validation():
    from uuid import uuid4
    from atlas.import_limits import MAX_IMPORT_BYTES

    path = '/api/v1/portfolio-imports/preview'
    large = client.post(path, content=b'{' + b' ' * MAX_IMPORT_BYTES,
                        headers={'Content-Type': 'application/json'})
    assert large.status_code == 413 and large.json()['code'] == 'import_too_large'
    rows = client.post(path, json={'name': 'Teste', 'request_id': str(uuid4()), 'transactions': [{}] * 1001})
    assert rows.status_code == 422
    [error] = rows.json()['detail']
    assert error['loc'] == ['body', 'transactions'] and '1 000' in error['msg']


def test_account_api_cache_policy_covers_success_and_failure():
    assert client.get('/api/v1/portfolios/demo/positions').headers['cache-control'] == 'private, no-store'
    assert client.get('/api/v1/portfolios/absent/positions').headers['cache-control'] == 'private, no-store'


def test_instrument_metadata_returns_partial_results_in_one_bounded_query():
    seed()
    response = client.get('/api/v1/instruments/metadata', params=[('symbols', 'AMD.US'), ('symbols', 'UNKNOWN.US')])
    assert response.status_code == 200
    assert response.json()['data']['AMD.US']['currency'] == 'USD'
    assert response.json()['missing'] == ['UNKNOWN.US']
    assert client.get('/api/v1/instruments/metadata', params=[('symbols', 'A.US')] * 61).status_code == 422


def test_money_boundary_round_trips_eight_places_without_silent_rounding():
    from sqlalchemy import delete
    from uuid import uuid4
    from atlas.db import Portfolio

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Precisão de teste'))
    path = f'/api/v1/portfolios/{account}/transactions'
    payload = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'side': 'BUY', 'currency': 'USD',
               'quantity': '1.12345678', 'price': '9999999999999999.99999999', 'fees': '0.12345678'}
    try:
        result = client.post(path, json=payload)
        assert result.status_code == 201, result.text
        for key in ('price', 'fees', 'quantity'):
            assert result.json()[key] == payload[key]
        rejected = client.post(path, json={**payload, 'price': '10000000000000000'})
        assert rejected.status_code == 422 and rejected.json()['code'] == 'validation_failed'
        assert client.post(path, json={**payload, 'quantity': '1.123456789'}).status_code == 422
        assert len(client.get(path).json()) == 1
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_metadata_discovers_exact_requested_listings_in_one_catalog_call(monkeypatch):
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Instrument
    from atlas.main import provider

    stem = 'XTB' + uuid4().hex[:8].upper()
    symbols = [stem + suffix + '.XETRA' for suffix in ('A', 'B', 'C', 'D')]
    alien = stem + 'E.XETRA'
    observed = []

    async def listings(exchange):
        observed.append(exchange)
        return [{'id': code, 'name': 'Fixture', 'exchange': exchange, 'currency': 'EUR'}
                for code in [*symbols[:3], alien]]

    monkeypatch.setattr(provider, 'exchange_listings', listings)
    path = '/api/v1/instruments/metadata'
    params = [('symbols', symbol) for symbol in symbols]
    try:
        assert client.get(path, params=params).raise_for_status().json()['data'] == {}
        assert observed == []
        discovered = client.get(path, params=[*params, ('discover', 'true')]).raise_for_status().json()
        assert set(discovered['data']) == set(symbols[:3])
        assert discovered['missing'] == [symbols[3]]
        assert observed == ['XETRA']
        assert set(client.get(path, params=params).raise_for_status().json()['data']) == set(symbols[:3])
        assert client.get(path, params={'symbols': alien}).raise_for_status().json()['data'] == {}
    finally:
        with Session.begin() as db:
            db.execute(delete(Instrument).where(Instrument.id.in_(symbols + [alien])))


def test_market_search_prioritises_exact_listings_and_preserves_original_spelling(monkeypatch):
    from unicodedata import normalize
    from uuid import uuid4
    from sqlalchemy import delete, update
    from atlas.db import Cache, Instrument
    from atlas.main import provider

    stem = 'MKT' + uuid4().hex[:8].upper()
    symbol = stem + '.B.US'
    other = stem + '.B.TO'
    similarity = stem + '.LSE'
    isin = 'US' + str(uuid4().int)[:10]
    phrase = 'Socie\u0301te\u0301 A&B (' + stem + '.B)'
    observed = []

    async def find(query):
        observed.append(query)
        return [
            {'id': similarity, 'name': 'Fundo semelhante', 'exchange': 'LSE', 'currency': 'GBP'},
            {'id': other, 'name': 'Fundo no Canadá', 'exchange': 'TO', 'currency': 'CAD', 'isin': isin},
            {'id': symbol, 'name': 'Société A&B', 'exchange': 'US', 'currency': 'USD',
             'isin': isin, 'instrument_type': 'ETF', 'primary_listing': True},
        ]

    monkeypatch.setattr(provider, 'search', find)
    try:
        for term in (symbol.lower(), isin.lower()):
            response = client.get('/api/v1/instruments/search', params={'q': term})
            assert response.status_code == 200, response.text
            first = response.json()['data'][0]
            assert first['id'] == symbol and first['instrument_type'] == 'ETF'
        original = client.get('/api/v1/instruments/search', params={'q': phrase})
        assert original.status_code == 200
        assert observed[-1] == normalize('NFC', phrase)
        assert [row['id'] for row in original.json()['data']] == [similarity, other, symbol]
        instrument_detail = client.get('/api/v1/instruments/' + symbol).json()
        assert instrument_detail['id'] == symbol
        assert instrument_detail['market_session']['timezone'] == 'America/New_York'
        api_root = '/api/v1/instruments/'
        assert client.get(api_root + other + '/listing-status').json()['data']['status'] == 'unsupported'
        assert client.get(api_root + symbol + '/listing-status').json()['data']['status'] == 'unsupported'
        with Session.begin() as db:
            db.execute(update(Instrument).where(Instrument.id == symbol).values(instrument_type='Common Stock'))

        async def listing(instrument):
            assert instrument == symbol
            return {'status': 'inactive', 'last_trading_date': '2026-01-05'}

        monkeypatch.setattr(provider, 'listing_status', listing)
        status = client.get(api_root + symbol + '/listing-status').json()
        assert status['source'] == 'EODHD' and status['data']['last_trading_date'] == '2026-01-05'
    finally:
        with Session.begin() as db:
            db.execute(delete(Instrument).where(Instrument.id.in_([similarity, other, symbol])))
            db.execute(delete(Cache).where(Cache.key.in_(['search:v2:' + normalize('NFC', term).casefold()
                                                       for term in (symbol, isin, phrase)])))
            db.execute(delete(Cache).where(Cache.key == 'listing-status:' + symbol))


def test_account_rename_archive_and_restore_preserve_the_ledger_identity():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Nome anterior'))
    path = f'/api/v1/portfolios/{account}'
    trade = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'side': 'BUY', 'quantity': '2',
             'currency': 'USD', 'price': '25'}
    try:
        assert client.post(path + '/transactions', json=trade).status_code == 201
        assert client.patch(path, json={'name': '   '}).status_code == 422
        renamed = client.patch(path, json={'name': '  Novo nome  '})
        assert renamed.status_code == 200 and renamed.json()['name'] == 'Novo nome'
        assert renamed.json()['id'] == account
        archived = client.patch(path, json={'archived': True})
        assert archived.status_code == 200 and archived.json()['archived_at']
        assert client.patch(path, json={'archived': True}).json()['archived_at'] == archived.json()['archived_at']
        assert client.get(path + '/transactions').json()[0]['portfolio_id'] == account
        assert any(row['portfolio_id'] == account for row in client.get('/api/v1/portfolios/aggregated/transactions').json())
        reopened = client.patch(path, json={'archived': False})
        assert reopened.status_code == 200 and reopened.json()['archived_at'] is None
        assert client.get(path + '/transactions').json()[0]['portfolio_id'] == account
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_account_order_and_initial_preference_are_persisted_and_respect_archive():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, PortfolioPreference

    seed()
    a, b = str(uuid4()), str(uuid4())
    with Session.begin() as db:
        db.add_all([Portfolio(id=a, name='Conta A'), Portfolio(id=b, name='Conta B')])
        original = {row.id: row.sort_order for row in db.scalars(select(Portfolio)) if row.id not in (a, b)}
    path = '/api/v1/portfolios'
    order = [b, a, *original]
    try:
        assert client.put(path + '/order', json={'ids': [a, a]}).status_code == 422
        updated = client.put(path + '/order', json={'ids': order})
        assert updated.status_code == 200, updated.text
        assert [row['id'] for row in client.get(path).json()[:2]] == [b, a]
        assert client.put(path + '/preferences', json={'account': b}).json() == {'account': b}
        assert client.get(path + '/preferences').json() == {'account': b}
        assert client.patch(path + '/' + b, json={'archived': True}).status_code == 200
        assert client.get(path + '/preferences').json() == {'account': 'aggregated'}
        assert client.put(path + '/preferences', json={'account': b}).status_code == 422
    finally:
        with Session.begin() as db:
            db.execute(delete(PortfolioPreference).where(PortfolioPreference.account_id.in_((a, b))))
            for aid, index in original.items():
                db.get(Portfolio, aid).sort_order = index
            db.execute(delete(Portfolio).where(Portfolio.id.in_((a, b))))


def test_transaction_pages_keep_filters_and_same_day_order():
    from csv import DictReader
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio

    seed()
    account = str(uuid4())
    day = '2026-01-05'
    ids = [f'{account}-{index}' for index in range(4)]
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Paginação de teste'))
        db.flush()
        db.add_all(Transaction(id=trade_id, portfolio_id=account, instrument_id='AMD.US',
                               date=date(2026, 1, 5 if index else 4), side='SELL' if index == 3 else 'BUY',
                               quantity=Decimal('1.23456789'), price=Decimal('25'), fees=Decimal('0'),
                               currency='USD', is_demo=False)
                   for index, trade_id in enumerate(ids))

    path = f'/api/v1/portfolios/{account}/transactions/page'
    filters = {'limit': 1, 'side': 'BUY', 'start': day, 'end': day, 'q': 'amd.'}
    try:
        first = client.get(path, params=filters)
        assert first.status_code == 200, first.text
        page = first.json()
        assert [row['id'] for row in page['data']] == [ids[2]]
        assert page['data'][0]['quantity'] == '1.23456789'
        assert page['next_cursor']

        second = client.get(path, params={**filters, 'cursor': page['next_cursor']})
        assert second.status_code == 200, second.text
        assert [row['id'] for row in second.json()['data']] == [ids[1]]
        assert second.json()['next_cursor'] is None

        for invalid in ({'cursor': '!'}, {'cursor': page['next_cursor'], 'side': 'SELL'},
                        {'limit': 0}, {'limit': 101}, {'start': '2026-01-06'}):
            assert client.get(path, params={**filters, **invalid}).status_code == 422
        assert client.get(path.replace(account, 'demo'), params={**filters, 'cursor': page['next_cursor']}).status_code == 422
        assert client.get(path, params={**filters, 'q': '%'}).json()['data'] == []
        assert client.get(path.removesuffix('/page')).json()[0]['id'] == ids[0]
        export = f'/api/v1/portfolios/{account}/exports/transactions'
        for term, expected in [('AMD.US', ids[1:3]), ('', ids[1:3]), ('NO_MATCH', [])]:
            response = client.get(export, params={**filters, 'q': term})
            assert response.status_code == 200, response.text
            assert [row['id'] for row in response.json()['data']] == expected
        csv = client.get(export, params={**filters, 'format': 'csv'})
        assert csv.status_code == 200, csv.text
        assert csv.headers['content-type'].startswith('text/csv')
        assert 'atlas-transactions.csv' in csv.headers['content-disposition']
        rows = list(DictReader(csv.text.splitlines()))
        assert [row['id'] for row in rows] == ids[1:3]
        assert [(row['date'], row['quantity'], row['price'], row['fees'], row['currency']) for row in rows] == [
            (day, '1.23456789', '25.00000000', '0.00000000', 'USD'),
        ] * 2
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_market_health_exposes_provider_state_without_credentials():
    response = client.get('/api/v1/market-health')
    assert response.status_code == 200, response.text
    details = response.json()['providers']
    assert {item['name'] for item in details} == {'EODHD', 'Twelve Data'}
    assert all('token' not in item and not item['configured'] for item in details)


def test_parallel_sells_cannot_spend_the_same_position():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, TransactionReceipt

    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Concorrência de teste'))
    path = f'/api/v1/portfolios/{account}/transactions'
    buy = {'instrument_id': 'AMD.US', 'date': '2026-01-05', 'side': 'BUY', 'quantity': '1', 'price': '100', 'currency': 'USD'}
    sale = {**buy, 'date': '2026-01-06', 'side': 'SELL'}

    try:
        assert client.post(path, json=buy).status_code == 201
        outcomes = [response.status_code for response in parallel_writes('POST', path,
                    {**sale, 'request_id': str(uuid4())}, {**sale, 'request_id': str(uuid4())})]
        assert outcomes.count(201) == 1
        assert sorted(outcomes)[1] in (409, 422)
        assert len(client.get(path).json()) == 2
    finally:
        with Session.begin() as db:
            ids = select(Transaction.id).where(Transaction.portfolio_id == account)
            db.execute(delete(TransactionReceipt).where(TransactionReceipt.transaction_id.in_(ids)))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_verified_rename_preserves_positions_cost_and_prices(monkeypatch):
    from csv import DictReader
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Cache, Instrument, ListingRename, Portfolio
    from atlas.main import provider

    account = str(uuid4())
    suffix = uuid4().hex[:10].upper()
    old, new, other = (f'{prefix}{suffix}.US' for prefix in ('OLD', 'NEW', 'DIFFERENT'))
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Ticker de teste'))
        db.add_all(Instrument(id=symbol, name=symbol, currency='USD', exchange='US', isin=isin)
                   for symbol, isin in ((old, 'US0000000001'), (new, 'US0000000001'), (other, 'US0000000002')))

    async def changes(start, end):
        assert start == end == '2026-03-03'
        return [{'old_symbol': old, 'new_symbol': new, 'effective': start}]

    async def prices(symbol, start, end):
        if symbol == old:
            assert end == '2026-03-02'
            return [{'date': '2026-03-02', 'close': '102', 'adjusted_close': '102'}]
        assert symbol == new and start == '2026-03-03'
        return [{'date': '2026-03-03', 'close': '108', 'adjusted_close': '108'}]

    async def splits(symbol, start, end):
        assert symbol == new and start == '2026-03-02' and end == '2026-03-03'
        return [{'date': '2026-03-03', 'new': '2', 'old': '1'}]

    monkeypatch.setattr(provider, 'symbol_changes', changes)
    monkeypatch.setattr(provider, 'prices', prices)
    monkeypatch.setattr(provider, 'splits', splits)
    path = f'/api/v1/portfolios/{account}'
    buy = {'instrument_id': old, 'date': '2026-03-02', 'side': 'BUY', 'quantity': '2', 'price': '100', 'currency': 'USD'}
    change = f'/api/v1/instruments/{old}/ticker-history'
    try:
        assert client.post(path + '/transactions', json=buy).status_code == 201
        assert client.post(change, json={'new_symbol': other, 'effective': '2026-03-03'}).status_code == 422
        result = client.post(change, json={'new_symbol': new, 'effective': '2026-03-03'})
        assert result.status_code == 201, result.text
        assert client.get(change).json()['current'] == new
        events = client.get(f'/api/v1/instruments/{new}/chart-events?start=2026-03-02&end=2026-03-03')
        assert events.status_code == 200, events.text
        assert events.json()['splits_checked_at']
        assert events.json()['data'] == [
            {'type': 'split', 'date': '2026-03-03', 'new': '2', 'old': '1', 'source': 'EODHD'},
            {'type': 'ticker_change', 'date': '2026-03-03', 'old_symbol': old, 'new_symbol': new, 'source': 'EODHD',
             'checked_at': client.get(change).json()['data'][0]['checked_at']},
        ]
        assert events.json()['data'][1]['checked_at']
        exported = client.get(f'/api/v1/instruments/{new}/prices.csv?start=2026-03-03&end=2026-03-03&basis=adjusted')
        assert exported.status_code == 200 and exported.headers['cache-control'] == 'no-store'
        [csv_row] = list(DictReader(exported.text.splitlines()))
        assert csv_row == {'date': '2026-03-03', 'price': '108', 'currency': 'USD', 'basis': 'adjusted',
                           'source': 'EODHD', 'stale_cache': 'false'}
        before = client.get(path + '/positions?as_of=2026-03-02').json()
        after = client.get(path + '/positions?as_of=2026-03-03').json()
        assert Decimal(before[old]['cost']) == Decimal(after[new]['cost']) == Decimal('200')
        history = client.get(path + '/history?start=2026-03-02&end=2026-03-03')
        assert history.status_code == 200, history.text
        assert [Decimal(row['value']) for row in history.json()['data']] == [Decimal('204'), Decimal('216')]
        assert set(history.json()['positions']) == {new}
        sale = client.post(path + '/transactions', json={**buy, 'instrument_id': new, 'side': 'SELL', 'date': '2026-03-03'})
        assert sale.status_code == 201, sale.text
        assert Decimal(client.get(path + '/positions?as_of=2026-03-03').json()[new]['quantity']) == 0
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(ListingRename).where(ListingRename.old_symbol == old))
            db.execute(delete(Instrument).where(Instrument.id.in_((old, new, other))))
            db.execute(delete(Cache).where(Cache.key.like(f'eod:%{suffix}%')))
            db.execute(delete(Cache).where(Cache.key.like(f'splits:v2:%{suffix}%')))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_ambiguous_trade_order_requires_review_and_keeps_audit():
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, TransactionRevision

    account, buy, sell = (str(uuid4()) for _ in range(3))
    day = date(2026, 3, 2)
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Ordem de teste'))
        db.flush()
        for identifier, side in ((buy, 'BUY'), (sell, 'SELL')):
            db.add(Transaction(id=identifier, portfolio_id=account, date=day, instrument_id='AMD.US',
                               side=side, quantity=Decimal(1), price=Decimal(100), fees=Decimal(0), currency='USD'))
    path = f'/api/v1/portfolios/{account}'
    review = path + '/trade-order-review'
    body = {'instrument_id': 'AMD.US', 'date': day.isoformat(), 'ids': [buy, sell], 'versions': {buy: 1, sell: 1}}
    try:
        assert client.get(path + '/positions').status_code == 422
        [group] = client.get(review).json()
        assert (group['portfolio_id'], group['instrument_id'], group['date']) == (account, 'AMD.US', day.isoformat())
        assert {row['id'] for row in group['rows']} == {buy, sell}
        assert client.put(review, json={**body, 'ids': [sell, buy]}).status_code == 422
        fixed = client.put(review, json=body)
        assert fixed.status_code == 200, fixed.text
        assert client.get(review).json() == []
        position = client.get(path + '/positions').json()['AMD.US']
        assert Decimal(position['quantity']) == 0
        assert client.put(review, json=body).status_code == 409
        [revision] = client.get(path + f'/transactions/{buy}/revisions').json()
        assert revision['previous']['day_order'] is None
        assert revision['updated']['day_order'] == 1
    finally:
        with Session.begin() as db:
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_((buy, sell))))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_confirmed_intraday_order_cannot_contradict_execution_times():
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, TransactionRevision

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Horas de execução fictícias'))
    path = f'/api/v1/portfolios/{account}'
    day = '2026-01-02'
    body = {'instrument_id': 'AMD.US', 'date': day, 'currency': 'USD', 'price': '100'}
    buy_time = day + 'T15:00:00Z'
    try:
        buy = client.post(path + '/transactions', json={**body, 'side': 'BUY', 'quantity': '3',
                                                       'executed_at': buy_time}).raise_for_status().json()
        assert client.post(path + '/transactions', json={**body, 'side': 'SELL', 'quantity': '1',
                                                         'executed_at': buy_time}).status_code == 422
        sale = client.post(path + '/transactions', json={**body, 'side': 'SELL', 'quantity': '1',
                                                        'executed_at': day + 'T16:00:00Z'}).raise_for_status().json()
        review = path + '/trade-order-review'
        assert client.get(review).json() == []
        order = {'instrument_id': 'AMD.US', 'date': day, 'ids': [sale['id'], buy['id']],
                 'versions': {buy['id']: 1, sale['id']: 1}}
        rejected = client.put(review, json=order)
        assert rejected.status_code == 422 and 'horas de execução' in rejected.json()['detail']
        assert client.get(path + f'/transactions/{buy["id"]}/revisions').json() == []
        position = client.get(path + '/positions?as_of=' + day).raise_for_status().json()['AMD.US']
        assert Decimal(position['quantity']) == 2 and Decimal(position['cost']) == 200
    finally:
        with Session.begin() as db:
            ids = select(Transaction.id).where(Transaction.portfolio_id == account)
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(ids)))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_historical_etf_analysis_never_uses_a_later_snapshot(monkeypatch):
    from datetime import date, datetime, timezone
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import EtfSnapshot, Instrument, Portfolio
    from atlas.main import provider

    account, identifier = str(uuid4()), str(uuid4())
    symbol = 'ETFTEST' + uuid4().hex[:8].upper() + '.US'
    with Session.begin() as db:
        db.add_all([Portfolio(id=account, name='ETF de teste'), Instrument(id=symbol, name='ETF fictício', currency='USD', exchange='US')])
        db.flush()
        db.add(Transaction(id=identifier, portfolio_id=account, date=date(2026, 1, 2), instrument_id=symbol,
                           side='BUY', quantity=Decimal(1), price=Decimal(100), fees=Decimal(0), currency='USD'))
        for day in (10, 20):
            observed = date(2026, 1, day)
            db.add(EtfSnapshot(instrument_id=symbol, observed_on=observed, fetched_at=datetime(2026, 1, day, tzinfo=timezone.utc),
                               profile={'kind': 'ETF', 'holdings': [{'ticker': 'AMD.US', 'weight': str(day)}]}))

    async def never(*args):
        raise AssertionError('Historical requests may only use stored profiles')

    monkeypatch.setattr(provider, 'allocation_profile', never)
    path = f'/api/v1/portfolios/{account}/allocation-profiles?as_of=2026-01-'
    try:
        assert client.get(path + '05').json()['unavailable'] == [symbol]
        earlier = client.get(path + '15')
        assert earlier.status_code == 200, earlier.text
        assert earlier.json()['profiles'][symbol]['holdings'][0]['weight'] == '10'
        assert client.get(path + '25').json()['profiles'][symbol]['holdings'][0]['weight'] == '20'
    finally:
        with Session.begin() as db:
            db.execute(delete(EtfSnapshot).where(EtfSnapshot.instrument_id == symbol))
            db.execute(delete(Transaction).where(Transaction.id == identifier))
            db.execute(delete(Instrument).where(Instrument.id == symbol))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_dividend_review_requires_explicit_selection_for_same_day_events(monkeypatch):
    from datetime import date, timedelta
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Cache, DividendLink, DividendLinkRevocation, DividendPayment, DividendPaymentRevision, Instrument, Portfolio
    from atlas.main import provider

    account, payment, foreign_payment = str(uuid4()), str(uuid4()), str(uuid4())
    symbol = 'DIVTEST' + uuid4().hex[:8].upper() + '.US'
    with Session.begin() as db:
        db.add_all([Portfolio(id=account, name='Dividendos de teste'),
                    Instrument(id=symbol, name='Ativo fictício', currency='USD', exchange='US')])

    async def distributions(instrument, start, end):
        assert instrument == symbol
        data = []
        if start <= '2026-03-30' <= end:
            data.append({'date': '2026-03-30', 'payment_date': '2026-04-04', 'currency': 'USD',
                         'amount_per_share': '0.25', 'adjusted_per_share': '0.25', 'period': 'Other'})
        if start <= '2026-05-04' <= end:
            event = {'date': '2026-05-04', 'payment_date': '2026-05-12', 'currency': 'USD',
                     'amount_per_share': '0.50', 'adjusted_per_share': '0.50'}
            data.extend([{**event, 'period': 'Quarterly'}, {**event, 'period': 'Special'}])
        return data

    future = (date.today() + timedelta(days=20)).isoformat()

    async def announced(instrument, start, end):
        assert instrument == symbol and start <= future <= end
        return [future]

    monkeypatch.setattr(provider, 'dividends', distributions)
    monkeypatch.setattr(provider, 'upcoming_dividends', announced)
    path = f'/api/v1/portfolios/{account}'
    queue = path + '/dividend-reconciliation'
    try:
        assert client.post(path + '/transactions', json={'instrument_id': symbol, 'date': '2026-04-01',
            'side': 'BUY', 'currency': 'USD', 'quantity': '4', 'price': '10'}).status_code == 201
        saved = client.post(path + '/dividend-payments', json={'request_id': payment, 'instrument_id': symbol,
            'payment_date': '2026-05-12', 'currency': 'USD', 'received_amount': '1.90', 'withheld_tax': None})
        assert saved.status_code == 201, saved.text
        [pending] = client.get(queue + '?start=2026-05-01&end=2026-06-01').json()
        assert pending['state'] == 'review' and sum(row['same_date'] for row in pending['candidates']) == 2
        selected = next(row for row in pending['candidates'] if row['period'] == 'Special')
        result = client.put(queue + '/' + payment, json={'event_key': selected['event_key'], 'reviewer': 'Revisor fictício'})
        assert result.status_code == 200, result.text
        assert result.json()['reviewer'] == 'Revisor fictício'
        [item] = client.get(queue + '?start=2026-05-01&end=2026-06-01').json()
        assert item['state'] == 'linked'
        report = client.get(path + '/dividend-payments?start=2026-05-01&end=2026-06-01').json()
        assert report['data'][0]['reconciled_ex_date'] == '2026-05-04'
        assert report['amounts']['USD']['gross'] is None and report['amounts']['USD']['missing_tax'] == 1
        calendar = client.get(path + '/dividends?start=2026-05-01&end=2026-06-01').json()['data']
        matched = next(row for row in calendar if row['event_key'] == selected['event_key'])
        assert matched['eligible_as_of'] == '2026-05-03'
        assert matched['received_amount'] == '1.90000000' and matched['gross_difference'] is None
        assert matched['payment_records'] == [{'id': payment, 'payment_date': '2026-05-12', 'portfolio_id': account}]
        original = saved.json()
        edit = {'version': 1, 'payment_date': '2026-05-12', 'currency': 'USD', 'received_amount': '1.75',
                'withheld_tax': '0.15', 'reason': 'Conferência do extrato'}
        entry = path + '/dividend-payments/' + payment
        updated = client.patch(entry, json=edit)
        assert updated.status_code == 200 and updated.json()['version'] == 2
        assert client.patch(entry, json=edit).status_code == 409
        [revision] = client.get(entry + '/revisions').json()
        assert revision['previous'] == original and revision['updated'] == updated.json()
        assert revision['reason'] == edit['reason']
        repeated = client.post(path + '/dividend-payments', json={'request_id': payment, 'instrument_id': symbol,
            'payment_date': '2026-05-12', 'currency': 'USD', 'received_amount': '1.90', 'withheld_tax': None})
        assert repeated.status_code == 201 and repeated.json() == original
        [item] = client.get(queue + '?start=2026-05-01&end=2026-06-01').json()
        assert item['state'] == 'linked'
        revoked = client.post(queue + '/' + payment + '/revoke', json={'event_key': selected['event_key'],
            'matched_at': item['link']['matched_at'], 'reason': 'Evento em revisão'})
        assert revoked.status_code == 200, revoked.text
        [item] = client.get(queue + '?start=2026-05-01&end=2026-06-01').json()
        assert item['state'] == 'review' and item['revocation']['reason'] == 'Evento em revisão'
        calendar = client.get(path + '/dividends?start=2026-05-01&end=2026-06-01').json()['data']
        assert all(not row['payment_records'] for row in calendar)
        assert {row['distribution_type'] for row in calendar} == {'regular', 'special'}
        eligible = client.get(path + '/dividends?start=2026-03-01&end=2026-06-01').json()['data']
        assert all(row['date'] != '2026-03-30' for row in eligible)
        saved_foreign = client.post(path + '/dividend-payments', json={'request_id': foreign_payment,
            'instrument_id': symbol, 'payment_date': '2026-05-12', 'currency': 'EUR', 'received_amount': '1.52'})
        assert saved_foreign.status_code == 201
        association = client.put(queue + '/' + foreign_payment, json={'event_key': selected['event_key'], 'reviewer': 'Revisor'})
        assert association.status_code == 200, association.text
        report = client.get(path + f'/instruments/{symbol}/dividends?start=2026-03-01').json()
        matched = next(row for row in report['data'] if row['event_key'] == selected['event_key'])
        assert matched['gross_difference'] is None and matched['received_amount'] is None
        assert matched['recorded_by_currency']['EUR']['net'] == '1.52000000'
        assert report['observations']['annual'][0]['amount_per_share'] == '1.25'
        [scheduled] = client.get(path + '/dividend-projection').json()['scheduled']
        assert scheduled['ex_date'] == future
        assert scheduled['payment_date'] is None and scheduled['amount'] is None and scheduled['currency'] is None
        assert scheduled['status'] == 'date_announced' and scheduled['distribution_type'] == 'unknown'
    finally:
        with Session.begin() as db:
            db.execute(delete(DividendLink).where(DividendLink.payment_id.in_([payment, foreign_payment])))
            db.execute(delete(DividendLinkRevocation).where(DividendLinkRevocation.payment_id == payment))
            db.execute(delete(DividendPaymentRevision).where(DividendPaymentRevision.payment_id == payment))
            db.execute(delete(DividendPayment).where(DividendPayment.id.in_([payment, foreign_payment])))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Cache).where(Cache.key.like('div-v2:' + symbol + ':%')))
            db.execute(delete(Cache).where(Cache.key.like('dividend-calendar:' + symbol + ':%')))
            db.execute(delete(Instrument).where(Instrument.id == symbol))
            db.execute(delete(Portfolio).where(Portfolio.id == account))

def test_endpoints_and_date_boundaries():
    assert client.get('/api/v1/health').status_code==200
    assert client.get('/api/v1/portfolios/demo/positions?as_of=2026-01-01').json()=={}
    assert client.get('/api/v1/portfolios/demo/positions?as_of=2026-01-02').json()['AMD.US']['quantity']=='1.00000000'
    assert client.get('/api/v1/portfolios/nope/transactions').status_code==404
    assert client.get('/api/v1/instruments/unknown').status_code==404
    assert client.get('/api/v1/instruments/AMD.US/prices?start=2026-02-02&end=2026-01-01').status_code==422
    assert client.get('/api/v1/instruments/search?q=AMD').status_code==503
    assert client.get('/api/v1/portfolios/demo/history?end=2026-01-01&start=2025-12-01').json()['data']==[]

def test_validation_and_oversell():
    body={'instrument_id':'AMD.US','date':'2026-01-02','side':'SELL','quantity':'2','price':'100','currency':'USD'}
    assert client.post('/api/v1/portfolios/demo/transactions',json=body).status_code==422
    body['quantity']='-1'
    assert client.post('/api/v1/portfolios/demo/transactions',json=body).status_code==422
    assert len(client.get('/api/v1/portfolios/demo/transactions').json())==1

def test_watchlist():
    assert client.put('/api/v1/watchlist/AMD.US').status_code==204
    assert client.get('/api/v1/watchlist').json()[0]['id']=='AMD.US'
    assert client.delete('/api/v1/watchlist/AMD.US').status_code==204
    assert client.get('/api/v1/watchlist').json()==[]


def test_void_trade_revalidates_ledger_and_preserves_audit_and_receipt():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, TransactionReceipt, TransactionRevision

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='EUR', archived_at=None))
    base = f'/api/v1/portfolios/{account}'
    path = base + '/transactions'
    body = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
            'quantity': '3', 'price': '100', 'request_id': str(uuid4())}
    void = {'version': 1, 'reason': 'Operação lançada por engano'}
    try:
        assert client.post('/api/v1/portfolios/aggregated/transactions', json=body).status_code == 422
        bought = client.post(path, json=body).raise_for_status().json()
        sale = client.post(path, json={**body, 'request_id': str(uuid4()), 'side': 'SELL',
                                       'quantity': '2', 'date': '2026-01-03'}).raise_for_status().json()
        buy_path, sale_path = (f'{path}/{row["id"]}' for row in (bought, sale))
        assert client.put(buy_path + '/void', json=void).status_code == 422
        assert client.get(buy_path + '/revisions').json() == []
        assert client.put('/api/v1/portfolios/demo/transactions/demo-amd-20260102/void', json=void).status_code == 422
        assert client.put(buy_path + '/void', json={**void, 'version': 2}).status_code == 409
        assert client.put(sale_path + '/void', json=void).raise_for_status().json()['voided_at']
        cancelled = client.put(buy_path + '/void', json=void).raise_for_status().json()
        assert cancelled['version'] == 2 and cancelled['voided_at']
        assert client.put(buy_path + '/void', json=void).json() == cancelled
        assert client.put(buy_path + '/void', json={**void, 'reason': 'Outro motivo'}).status_code == 409
        [revision] = client.get(buy_path + '/revisions').json()
        assert revision['reason'] == void['reason']
        assert revision['previous']['version'] == 1 and revision['updated'] == cancelled
        assert client.post(path, json=body).json() == bought
        assert client.get(path).json() == []
        assert client.get(path + '/page').json()['data'] == []
        assert client.get(base + '/positions?as_of=2026-01-03').json() == {}
        assert client.get(base + '/exports/transactions').json()['data'] == []
        assert bought['id'] not in client.get('/api/v1/portfolios/aggregated/exports/transactions?format=csv').text
        assert client.patch(buy_path, json={'version': 2, 'reason': 'Correção', 'date': '2026-01-02',
                                          'price': '105', 'quantity': '3'}).status_code == 409
        with Session() as db:
            assert db.get(Transaction, bought['id']).voided_at is not None
    finally:
        with Session.begin() as db:
            ids = select(Transaction.id).where(Transaction.portfolio_id == account)
            db.execute(delete(TransactionReceipt).where(TransactionReceipt.transaction_id.in_(ids)))
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(ids)))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_trade_correction_audits_changes_and_rejects_later_oversell():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio, TransactionReceipt, TransactionRevision

    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Correções de teste'))
    path = f'/api/v1/portfolios/{account}/transactions'
    body = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
            'quantity': '3', 'price': '100', 'request_id': str(uuid4())}
    try:
        bought = client.post(path, json=body)
        assert bought.status_code == 201, bought.text
        trade_id = bought.json()['id']
        assert client.post(path, json={**body, 'quantity': '3.000'}).json() == bought.json()
        assert client.post(path, json={**body, 'quantity': '4'}).status_code == 409
        sale = client.post(path, json={**body, 'request_id': str(uuid4()), 'side': 'SELL',
                                       'quantity': '2', 'date': '2026-01-03'})
        assert sale.status_code == 201, sale.text
        fields = {'version': 1, 'reason': 'Preço corrigido', 'date': '2026-01-02', 'price': '105', 'fees': '0'}
        assert client.patch(f'{path}/{trade_id}', json={**fields, 'quantity': '1'}).status_code == 422
        assert client.get(f'{path}/{trade_id}/revisions').json() == []
        correction = {**fields, 'quantity': '3'}
        outcomes = parallel_writes('PATCH', f'{path}/{trade_id}', correction, correction)
        assert sorted(result.status_code for result in outcomes) == [200, 409]
        corrected = next(result for result in outcomes if result.status_code == 200)
        assert corrected.json()['version'] == 2
        assert client.patch(f'{path}/{trade_id}', json={**fields, 'quantity': '3'}).status_code == 409
        [revision] = client.get(f'{path}/{trade_id}/revisions').json()
        assert revision['previous']['price'] == '100.00000000'
        assert revision['updated']['price'] == '105.00000000'
        assert client.post(path, json=body).json() == bought.json()
        assert len(client.get(path).json()) == 2
        positions = client.get(f'/api/v1/portfolios/{account}/positions?as_of=2026-01-02').json()
        assert positions['AMD.US']['cost'] == '315.0000000000000000'
    finally:
        with Session.begin() as db:
            ids = select(Transaction.id).where(Transaction.portfolio_id == account)
            db.execute(delete(TransactionReceipt).where(TransactionReceipt.transaction_id.in_(ids)))
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(ids)))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_import_preview_does_not_write_and_export_preserves_scope_and_precision():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import DividendPayment, ImportBatch, Portfolio

    account = str(uuid4())
    buy = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
           'quantity': '1.12345678', 'price': '100.01234567'}
    payment = {'instrument_id': 'AMD.US', 'payment_date': '2026-01-03', 'currency': 'EUR',
               'received_amount': '0.12345678', 'withheld_tax': None}
    path = '/api/v1/portfolio-imports'
    batch = {'request_id': account, 'name': 'Importação de teste', 'transactions': [buy, {**buy, 'currency': 'EUR'}, buy],
             'payments': [payment]}
    try:
        response = client.post(path + '/preview', json=batch)
        assert response.status_code == 200, response.text
        preview = response.json()
        assert preview['ready'] == {'transactions': 2, 'payments': 1}
        assert [issue['line'] for issue in preview['errors']] == [2]
        assert preview['errors'][0]['field'] == 'currency'
        assert any('duplicado' in issue['message'] for issue in preview['warnings'])
        assert any(issue['category'] == 'payments' for issue in preview['warnings'])
        assert client.get(f'/api/v1/portfolios/{account}/transactions').status_code == 404
        assert client.post(path, json=batch).status_code == 422
        batch['transactions'] = [buy]
        outcomes = parallel_writes('POST', path, batch, batch)
        assert [result.status_code for result in outcomes] == [201, 201]
        assert outcomes[0].json() == outcomes[1].json()
        export = f'/api/v1/portfolios/{account}/exports'
        report = client.get(export + '/transactions?start=2026-01-02&end=2026-01-02')
        assert 'attachment' in report.headers['content-disposition']
        [transaction] = report.json()['data']
        assert transaction['price'] == buy['price']
        assert transaction['quantity'] == buy['quantity']
        assert transaction['portfolio_id'] == account
        assert client.get(export + '/transactions?start=2026-01-03').json()['data'] == []
        [received] = client.get(export + '/dividend-payments').json()['data']
        assert received['currency'] == 'EUR' and received['received_amount'] == payment['received_amount']
        assert received['origin'] == 'import'
        csv = client.get(export + '/dividend-payments?year=2026&currency=EUR&format=csv')
        assert csv.status_code == 200 and 'atlas-dividend-payments.csv' in csv.headers['content-disposition']
        assert '2026-01-03,EUR,,,' in csv.text and '0.12345678' in csv.text
        filtered = client.get(export + '/dividend-payments?year=2026&currency=USD')
        assert filtered.status_code == 200 and filtered.json()['data'] == []
        assert client.get(export + '/cash-entries').json()['data'] == []
    finally:
        with Session.begin() as db:
            db.execute(delete(ImportBatch).where(ImportBatch.portfolio_id == account))
            db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_import_dividends_without_reimporting_transactions():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import DividendPayment, ImportBatch, Portfolio

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Importação de dividendos XTB'))
    path = f'/api/v1/portfolios/{account}/imports'
    payment = {'instrument_id': 'AMD.US', 'payment_date': '2026-01-03', 'currency': 'EUR',
               'received_amount': '1.70000001', 'withheld_tax': '0.3', 'import_source': 'XTB',
               'external_reference': 'xtb-payment-test'}
    empty = {'request_id': str(uuid4()), 'transactions': [], 'payments': []}
    batch = {**empty, 'payments': [payment]}
    try:
        assert client.post(path + '/preview', json=empty).status_code == 422
        response = client.post(path + '/preview', json=batch)
        assert response.status_code == 200, response.text
        preview = response.json()
        assert preview['ready'] == {'transactions': 0, 'payments': 1}
        assert preview['errors'] == []
        request = {**batch, 'preview_token': preview['preview_token']}
        first = client.post(path, json=request)
        second = client.post(path, json=request)
        assert first.status_code == second.status_code == 201
        assert first.json() == second.json()
        [received] = client.get(f'/api/v1/portfolios/{account}/exports/dividend-payments').json()['data']
        assert received['received_amount'] == payment['received_amount']
        assert received['currency'] == 'EUR' and received['origin'] == 'import'
        assert client.get(f'/api/v1/portfolios/{account}/transactions').json() == []
        duplicate = client.post(path + '/preview', json={**batch, 'request_id': str(uuid4())}).raise_for_status().json()
        assert duplicate['errors'] == []
        assert duplicate['ready'] == {'transactions': 0, 'payments': 0}
        assert [(row['category'], row['line']) for row in duplicate['duplicates']] == [('payments', 1)]
    finally:
        with Session.begin() as db:
            db.execute(delete(ImportBatch).where(ImportBatch.portfolio_id == account))
            db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_import_into_existing_account_revalidates_the_reviewed_ledger(monkeypatch):
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import DividendPayment, DividendPaymentRevision, ImportBatch, Portfolio, TransactionRevision
    from atlas import portfolio_import_routes as atlas_api

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Conta para importação'))
    path = f'/api/v1/portfolios/{account}'
    buy = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
           'quantity': '3', 'price': '100'}
    sell = {**buy, 'date': '2026-01-03', 'side': 'SELL', 'quantity': '1'}
    batch = {'request_id': str(uuid4()), 'transactions': [sell], 'payments': [
        {'instrument_id': 'AMD.US', 'payment_date': '2026-01-03', 'currency': 'USD', 'received_amount': '0.25'},
    ]}
    try:
        assert client.post(path + '/imports/preview', json=batch).json()['errors']
        assert client.post(path + '/transactions', json=buy).status_code == 201
        initial = client.post(path + '/imports/preview', json=batch)
        assert not initial.json()['errors'] and initial.json()['preview_token']
        with Session.begin() as writing:
            writing.execute(select(Portfolio.id).where(Portfolio.id == account).with_for_update())
            locked = client.post(path + '/imports', json={**batch, 'preview_token': initial.json()['preview_token']})
            assert locked.status_code == 409 and 'gravação em curso' in locked.json()['detail']
            assert client.get(path + '/imports').json()['data'] == []
        assert client.post(path + '/transactions', json={**buy, 'date': '2026-01-04'}).status_code == 201
        stale = client.post(path + '/imports', json={**batch, 'preview_token': initial.json()['preview_token']})
        assert stale.status_code == 409, stale.text
        assert len(client.get(path + '/transactions').json()) == 2
        fresh = client.post(path + '/imports/preview', json=batch).json()['preview_token']
        saved = client.post(path + '/imports', json={**batch, 'preview_token': fresh})
        assert saved.status_code == 201, saved.text
        assert saved.json()['id'] == account
        retry = client.post(path + '/imports', json={**batch, 'preview_token': fresh})
        assert retry.status_code == 201 and retry.json() == saved.json()
        conflict = client.post(path + '/imports', json={**batch, 'preview_token': fresh, 'transactions': [{**sell, 'quantity': '2'}]})
        assert conflict.status_code == 409
        assert len(client.get(path + '/transactions').json()) == 3
        history = client.get(path + '/imports').json()['data']
        assert len(history) == 1 and history[0]['request_id'] == batch['request_id']
        assert history[0]['imported_at'] and history[0]['transactions'] == history[0]['payments'] == 1
        entries_url = f'{path}/imports/{batch["request_id"]}/entries'
        entries = client.get(entries_url).raise_for_status().json()['data']
        assert [(row['kind'], row['status'], row['version'], row['side']) for row in entries] == [
            ('transaction', 'active', 1, 'SELL'), ('dividend-payment', 'active', 1, None),
        ]
        assert all(row['instrument'] == 'AMD.US' and row['operation_date'] == '2026-01-03' for row in entries)
        assert client.get(entries_url.replace(f'/portfolios/{account}/', '/portfolios/demo/')).status_code == 404
        request_id = str(uuid4())
        purchase = {'request_id': request_id, 'transactions': [{**buy, 'date': '2026-01-06', 'quantity': '2'}]}
        token = client.post(path + '/imports/preview', json=purchase).json()['preview_token']
        assert client.post(path + '/imports', json={**purchase, 'preview_token': token}).status_code == 201
        reversal = f'{path}/imports/{request_id}/reversal-preview'
        assert client.get(reversal).json()['allowed'] is True
        assert client.post(path + '/transactions', json={**sell, 'date': '2026-01-07', 'quantity': '6'}).status_code == 201
        blocked = client.get(reversal)
        assert blocked.status_code == 200 and blocked.json()['allowed'] is False
        assert blocked.json()['reasons']
        assert len(client.get(path + '/transactions').json()) == 5
        blocked_execution = reversal.removesuffix('-preview')
        command = {'reason': 'Extrato importado por engano'}
        assert client.put(blocked_execution, json=command).status_code == 422
        assert len(client.get(path + '/transactions').json()) == 5

        mixed = f'{path}/imports/{batch["request_id"]}/reversal'
        write_entry = atlas_api.void_ledger_entry

        def fail_after_flushing_dividend(db, row, reason, changed_at):
            result = write_entry(db, row, reason, changed_at)
            db.flush()
            if isinstance(row, DividendPayment):
                raise RuntimeError('Falha simulada após gravar alterações na transação')
            return result

        with monkeypatch.context() as failure:
            failure.setattr(atlas_api, 'void_ledger_entry', fail_after_flushing_dividend)
            assert client.put(mixed, json=command).status_code == 500
        assert len(client.get(path + '/transactions').json()) == 5
        [remaining_dividend] = client.get(path + '/exports/dividend-payments').json()['data']
        assert remaining_dividend['voided_at'] is None
        assert client.get(mixed + '-preview').json()['allowed'] is True
        with Session.begin() as writing:
            writing.execute(select(Portfolio.id).where(Portfolio.id == account).with_for_update())
            assert client.put(mixed, json=command).status_code == 409
            assert len(client.get(path + '/transactions').json()) == 5
        response = client.put(mixed, json=command).raise_for_status().json()
        assert response['reversed_at'] and response['reason'] == command['reason']
        transaction, dividend = response['rows']
        assert [row['kind'] for row in response['rows']] == ['transaction', 'dividend-payment']
        assert all(row['status'] == 'voided' for row in response['rows'])
        assert [(row['id'], row['status'], row['version']) for row in client.get(entries_url).json()['data']] == [
            (transaction['id'], 'voided', 2), (dividend['id'], 'voided', 2),
        ]
        assert len(client.get(path + '/transactions').json()) == 4
        assert client.get(path + '/exports/dividend-payments').json()['data'] == []
        assert dividend['id'] not in client.get('/api/v1/portfolios/aggregated/exports/dividend-payments?format=csv').text
        assert client.get(f'{path}/transactions/{transaction["id"]}/revisions').json()[0]['reason'] == command['reason']
        assert client.get(f'{path}/dividend-payments/{dividend["id"]}/revisions').json()[0]['reason'] == command['reason']
        assert client.put(mixed, json=command).json() == response
        assert client.put(mixed, json={'reason': 'Outro motivo'}).status_code == 409
        assert client.get(mixed + '-preview').json()['allowed'] is False
        assert client.post(path + '/imports', json={**batch, 'preview_token': fresh}).json() == saved.json()
        assert len(client.get(path + '/transactions').json()) == 4
    finally:
        with Session.begin() as db:
            tx = select(Transaction.id).where(Transaction.portfolio_id == account)
            div = select(DividendPayment.id).where(DividendPayment.portfolio_id == account)
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(tx)))
            db.execute(delete(DividendPaymentRevision).where(DividendPaymentRevision.payment_id.in_(div)))
            db.execute(delete(ImportBatch).where(ImportBatch.portfolio_id == account))
            db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_cost_and_fees_reconcile_between_positions_lots_sales_and_csv():
    from csv import DictReader
    from decimal import Decimal
    from io import StringIO
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Portfolio

    seed()
    a, b = str(uuid4()), str(uuid4())
    with Session.begin() as db:
        db.add_all([Portfolio(id=a, name='Custos de teste A'), Portfolio(id=b, name='Custos de teste B')])
    base = f'/api/v1/portfolios/{a}'
    instruments = {'instrument_id': 'AMD.US', 'currency': 'USD'}
    try:
        for account, day, side, quantity, price, fee in (
            (a, '02', 'BUY', '2', '100', '2'), (a, '03', 'BUY', '2', '120', '2'),
            (a, '04', 'SELL', '1', '150', '1'), (a, '05', 'SELL', '3', '110', '3'),
            (a, '06', 'BUY', '2', '80', '4'), (b, '02', 'BUY', '1', '200', '1'),
        ):
            client.post(f'/api/v1/portfolios/{account}/transactions', json={
                **instruments, 'date': f'2026-01-{day}', 'side': side, 'quantity': quantity,
                'price': price, 'fees': fee,
            }).raise_for_status()

        def holding(path, day):
            return client.get(path + f'/positions?as_of=2026-01-{day}').raise_for_status().json()['AMD.US']

        after_sale = holding(base, '04')
        assert Decimal(after_sale['quantity']) == 3
        assert Decimal(after_sale['cost']) == 333
        assert Decimal(after_sale['average_cost']) == 111
        lots = client.get(base + '/open-lots?as_of=2026-01-04').raise_for_status().json()['data']
        assert len(lots) == 2
        assert sum(Decimal(row['quantity']) for row in lots) == 3
        assert sum(Decimal(row['cost']) for row in lots) == 333
        assert sum(Decimal(row['fees']) for row in lots) == 3
        closed = holding(base, '05')
        assert Decimal(closed['quantity']) == Decimal(closed['cost']) == 0
        assert client.get(base + '/open-lots?as_of=2026-01-05').raise_for_status().json()['data'] == []
        assert Decimal(holding(base, '06')['cost']) == 164
        assert Decimal(holding('/api/v1/portfolios/aggregated', '06')['cost']) == Decimal('365') + Decimal('223.47')
        sales = client.get(base + '/realized-sales?end=2026-01-06').raise_for_status().json()['data']
        assert [(Decimal(row['cost_basis']), Decimal(row['net_proceeds']), Decimal(row['gain'])) for row in sales] == [
            (Decimal('333'), Decimal('327'), Decimal('-6')),
            (Decimal('111'), Decimal('149'), Decimal('38')),
        ]
        csv = client.get(base + '/exports/transactions?format=csv').raise_for_status().text
        fees = sum(Decimal(row['fees']) for row in DictReader(StringIO(csv)))
        assert fees == 12
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id.in_((a, b))))
            db.execute(delete(Portfolio).where(Portfolio.id.in_((a, b))))


def test_aggregated_cash_keeps_balances_separate_by_account_and_currency():
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashCheckpoint, Portfolio

    a, b = str(uuid4()), str(uuid4())
    with Session.begin() as db:
        db.add_all([Portfolio(id=a, name='Tesouraria A'), Portfolio(id=b, name='Tesouraria B')])
    expected = {(a, 'USD'): '750', (a, 'EUR'): '90', (b, 'USD'): '250'}
    try:
        for (account, currency), amount in expected.items():
            response = client.post(f'/api/v1/portfolios/{account}/cash-checkpoints', json={
                'request_id': str(uuid4()), 'kind': 'OPENING', 'date': '2026-01-02',
                'currency': currency, 'amount': amount,
            })
            assert response.status_code == 201, response.text
        result = client.get('/api/v1/portfolios/aggregated/cash-balances?as_of=2026-01-03').json()
        assert { (row['portfolio_id'], row['currency']): Decimal(row['balance'])
                for row in result['data'] if row['portfolio_id'] in (a, b)} == {
                    key: Decimal(amount) for key, amount in expected.items()}
        assert {row['account_name'] for row in result['data'] if row['portfolio_id'] in (a, b)} == {'Tesouraria A', 'Tesouraria B'}
        assert not result.get('converted')
    finally:
        with Session.begin() as db:
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id.in_((a, b))))
            db.execute(delete(Portfolio).where(Portfolio.id.in_((a, b))))


def test_cash_checkpoint_routes_keep_opening_separate_from_statement():
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashCheckpoint, CashEntry, Portfolio

    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Reconciliação de teste'))
    path = f'/api/v1/portfolios/{account}'
    opening = {'kind': 'OPENING', 'date': '2026-02-02', 'currency': 'USD', 'amount': '850', 'request_id': str(uuid4())}
    observed = {**opening, 'kind': 'STATEMENT', 'amount': '1075', 'request_id': str(uuid4())}
    movement = {'request_id': str(uuid4()), 'date': '2026-02-02', 'kind': 'DEPOSIT', 'amount': '200',
                'currency': 'USD', 'to_portfolio_id': account}
    try:
        for _ in range(2):
            saved = client.post(path + '/cash-checkpoints', json=opening)
            assert saved.status_code == 201, saved.text
        assert client.post(path + '/cash-checkpoints', json={**opening, 'request_id': str(uuid4())}).status_code == 409
        assert client.post(path + '/cash-checkpoints', json=observed).status_code == 201
        assert client.post('/api/v1/cash-entries', json=movement).status_code == 201
        response = client.get(path + '/cash-balances?as_of=2026-02-02&currency=USD')
        assert response.status_code == 200, response.text
        balance = response.json()
        assert Decimal(balance['converted']['value']) == Decimal('1050')
        assert Decimal(balance['statements'][0]['difference']) == Decimal('25')
        assert balance['statements'][0]['review_from'] == '2026-02-02'
    finally:
        with Session.begin() as db:
            db.execute(delete(CashEntry).where(CashEntry.to_portfolio_id == account))
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_fx_conversion_is_atomic_in_both_accounts_and_not_duplicated():
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashCheckpoint, CashConversion, Portfolio

    source, destination = str(uuid4()), str(uuid4())
    with Session.begin() as db:
        db.add_all([Portfolio(id=source, name='Origem fictícia'), Portfolio(id=destination, name='Destino fictício')])
    body = {'request_id': str(uuid4()), 'date': '2026-02-02', 'from_portfolio_id': source, 'to_portfolio_id': destination,
            'from_currency': 'USD', 'to_currency': 'EUR', 'from_amount': '100', 'to_amount': '93.125', 'fee': '1.15'}
    try:
        invalid = client.post('/api/v1/cash-conversions', json={**body, 'to_currency': 'USD'})
        assert invalid.status_code == 422
        for account, currency in ((source, 'USD'), (destination, 'EUR')):
            response = client.post(f'/api/v1/portfolios/{account}/cash-checkpoints', json={
                'request_id': str(uuid4()), 'kind': 'OPENING', 'date': '2026-02-01', 'currency': currency, 'amount': '200',
            })
            assert response.status_code == 201, response.text
        for _ in range(2):
            response = client.post('/api/v1/cash-conversions', json=body)
            assert response.status_code == 201, response.text
            assert Decimal(response.json()['rate']) == Decimal('0.93125')
        for account, expected in ((source, '98.85'), (destination, '293.125')):
            [row] = client.get(f'/api/v1/portfolios/{account}/cash-balances?as_of=2026-02-02').json()['data']
            assert Decimal(row['balance']) == Decimal(expected)
        for account in (source, destination, 'aggregated'):
            rows = client.get(f'/api/v1/portfolios/{account}/cash-conversions?start=2026-02-01&end=2026-02-02').json()
            assert [row['id'] for row in rows].count(body['request_id']) == 1
    finally:
        with Session.begin() as db:
            db.execute(delete(CashConversion).where(CashConversion.id == body['request_id']))
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id.in_((source, destination))))
            db.execute(delete(Portfolio).where(Portfolio.id.in_((source, destination))))


def test_trade_fee_captures_fx_date_and_cash_uses_original_currency(monkeypatch):
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashCheckpoint, Portfolio
    from atlas.main import provider

    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Comissões de teste'))

    async def rates(symbol, start, end):
        assert symbol == 'EURUSD.FOREX' and start <= '2026-02-05' <= end
        return [{'date': '2026-02-05', 'close': '1.12345678', 'adjusted_close': '1.12345678'}]

    monkeypatch.setattr(provider, 'prices', rates)
    path = f'/api/v1/portfolios/{account}'
    try:
        trade = client.post(path + '/transactions', json={
            'instrument_id': 'AMD.US', 'date': '2026-02-06', 'currency': 'USD', 'side': 'BUY',
            'quantity': '1', 'price': '100', 'fees': '1.25', 'fee_currency': 'EUR',
        })
        assert trade.status_code == 201, trade.text
        assert trade.json()['fee_fx_date'] == '2026-02-05'
        positions = client.get(path + '/positions?as_of=2026-02-06').json()
        assert Decimal(positions['AMD.US']['cost']) == Decimal('101.404320975')
        for currency, amount in (('USD', '200'), ('EUR', '10')):
            assert client.post(path + '/cash-checkpoints', json={
                'request_id': str(uuid4()), 'kind': 'OPENING', 'date': '2026-02-06',
                'currency': currency, 'amount': amount,
            }).status_code == 201
        cash = client.get(path + '/cash-balances?as_of=2026-02-06').json()
        assert {row['currency']: Decimal(row['balance']) for row in cash['data']} == {
            'USD': Decimal('100'), 'EUR': Decimal('8.75'),
        }
    finally:
        with Session.begin() as db:
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_reverse_split_fraction_reduces_cost_and_receipts_follow_payment_date(monkeypatch):
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import Cache, CashCheckpoint, Portfolio, SplitSettlement, TransactionRevision
    from atlas.main import provider

    seed()
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Split de teste'))
    path = f'/api/v1/portfolios/{account}'
    body = {'instrument_id': 'AMD.US', 'split_date': '2026-06-02',
            'payment_date': '2026-06-05', 'quantity': '0.4', 'amount': '40', 'currency': 'USD', 'reference': 'SPLIT-TESTE'}
    try:
        bought = client.post(path + '/transactions', json={
            'instrument_id': 'AMD.US', 'date': '2026-06-01', 'side': 'BUY', 'quantity': '7', 'price': '100', 'currency': 'USD',
        })
        assert bought.status_code == 201, bought.text
        body['request_id'] = bought.json()['id']

        async def splits(symbol, start, end):
            if symbol == 'AMD.US' and start <= '2026-06-02' <= end:
                return [{'date': '2026-06-02', 'new': '1', 'old': '5'}]
            return []

        monkeypatch.setattr(provider, 'token', 'artificial test only')
        monkeypatch.setattr(provider, 'splits', splits)
        registered = client.post(path + '/cash-checkpoints', json={
            'request_id': str(uuid4()), 'kind': 'OPENING', 'date': '2026-06-01', 'currency': 'USD', 'amount': '1000',
        })
        assert registered.status_code == 201, registered.text
        assert client.post(path + '/split-settlements', json={**body, 'quantity': '0.3'}).status_code == 422
        for _ in range(2):
            saved = client.post(path + '/split-settlements', json=body)
            assert saved.status_code == 201, saved.text
        position = client.get(path + '/positions?as_of=2026-06-02').json()['AMD.US']
        assert Decimal(position['quantity']) == Decimal(1)
        assert Decimal(position['cost']) == Decimal(500)
        for day, expected in (('2026-06-04', '300'), ('2026-06-05', '340')):
            cash = client.get(path + f'/cash-balances?as_of={day}').json()['data'][0]
            assert Decimal(cash['balance']) == Decimal(expected)
        assert client.put(path + f'/transactions/{body["request_id"]}/void',
                          json={'version': 1, 'reason': 'Operação lançada por engano'}).status_code == 422
        assert len(client.get(path + '/transactions').json()) == 1
    finally:
        with Session.begin() as db:
            ids = select(Transaction.id).where(Transaction.portfolio_id == account)
            db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(ids)))
            db.execute(delete(Cache).where(Cache.key.like('splits:v2:AMD.US:2026-06-02:%')))
            db.execute(delete(SplitSettlement).where(SplitSettlement.portfolio_id == account))
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id == account))
            db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))


def test_cash_transfer_is_atomic_and_retries_do_not_duplicate_it():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashEntry, Portfolio

    destination, reference = str(uuid4()), str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=destination, name='Cash test'))
    body = {'request_id': reference, 'date': '2026-01-02', 'kind': 'TRANSFER', 'amount': '12.35',
            'currency': 'USD', 'from_portfolio_id': 'demo', 'to_portfolio_id': destination}
    try:
        for response in parallel_writes('POST', '/api/v1/cash-entries', body, body):
            assert response.status_code == 201, response.text
            assert response.json()['id'] == reference
        assert client.post('/api/v1/cash-entries', json={**body, 'amount': '13'}).status_code == 409
        assert client.post('/api/v1/cash-entries', json={**body, 'to_portfolio_id': 'demo'}).status_code == 422
        for account in ('demo', destination, 'aggregated'):
            rows = client.get(f'/api/v1/portfolios/{account}/cash-entries?start=2026-01-01').json()
            assert [row['id'] for row in rows].count(reference) == 1
    finally:
        with Session.begin() as db:
            db.execute(delete(CashEntry).where(CashEntry.id == reference))
            db.execute(delete(Portfolio).where(Portfolio.id == destination))


def test_cash_corrections_preserve_retries_and_update_both_transfer_legs():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashEntry, CashEntryRevision, Portfolio

    seed()
    destination, transfer, deposit = (str(uuid4()) for _ in range(3))
    with Session.begin() as db:
        db.add(Portfolio(id=destination, name='Conta de teste'))
    root = '/api/v1/cash-entries'
    originals = [
        {'request_id': transfer, 'date': '2026-01-02', 'kind': 'TRANSFER', 'amount': '10', 'currency': 'USD',
         'from_portfolio_id': 'demo', 'to_portfolio_id': destination},
        {'request_id': deposit, 'date': '2026-01-02', 'kind': 'DEPOSIT', 'amount': '5', 'currency': 'EUR',
         'to_portfolio_id': destination},
    ]
    try:
        for body in originals:
            path = f'{root}/{body["request_id"]}'
            created = client.post(root, json=body)
            assert created.status_code == 201, created.text
            edit = {'version': 1, 'date': '2026-01-03', 'amount': '12', 'reason': 'Valor do extrato confirmado'}
            fixed = client.patch(path, json=edit)
            assert fixed.status_code == 200 and fixed.json()['version'] == 2
            assert client.patch(path, json=edit).status_code == 409
            assert client.post(root, json=body).json() == created.json()
            history = client.get(path + '/revisions').json()
            assert len(history) == 1 and history[0]['reason'] == edit['reason']
            assert history[0]['previous']['date'] == body['date']
        endpoint = '/api/v1/portfolios/aggregated/cash-statement?start=2026-01-03&end=2026-01-03'
        rows = {(group['portfolio_id'], group['currency']): row for group in client.get(endpoint).json()['data']
                for row in group['movements'] if row['source_id'] == transfer}
        assert rows['demo', 'USD']['amount'] == '-12.00000000'
        assert rows[destination, 'USD']['amount'] == '12.00000000'
    finally:
        with Session.begin() as db:
            db.execute(delete(CashEntryRevision).where(CashEntryRevision.entry_id.in_((transfer, deposit))))
            db.execute(delete(CashEntry).where(CashEntry.id.in_((transfer, deposit))))
            db.execute(delete(Portfolio).where(Portfolio.id == destination))


def test_conversion_reversal_keeps_original_and_uses_dated_reference_rate(monkeypatch):
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashConversion, Portfolio

    async def prices(db, symbol, start, end):
        assert symbol == 'EURUSD.FOREX'
        return {'data': [{'date': '2026-01-02', 'close': '1.25'}], 'source': 'TEST FX', 'stale': False}

    monkeypatch.setattr('atlas.cash_routes.get_prices', prices)
    seed()
    destination, identifier, reversal = (str(uuid4()) for _ in range(3))
    with Session.begin() as db:
        db.add(Portfolio(id=destination, name='Destino de teste'))
    root = '/api/v1/cash-conversions'
    data = {'request_id': identifier, 'date': '2026-01-03', 'from_portfolio_id': 'demo',
            'to_portfolio_id': destination, 'from_amount': '100', 'to_amount': '79',
            'from_currency': 'USD', 'to_currency': 'EUR', 'fee': '1'}
    try:
        assert client.post(root, json=data).status_code == 201
        listing = f'/api/v1/portfolios/{destination}/cash-conversions'
        row = client.get(listing, params={'start': '2026-01-03', 'end': '2026-01-03'}).json()[0]
        assert row['rate'] == '0.79' and row['reference'] == {'rate': '0.8', 'date': '2026-01-02', 'source': 'TEST FX'}
        path = f'{root}/{identifier}/reversal'
        request = {'request_id': reversal, 'date': '2026-02-05', 'reason': 'Conversão repetida'}
        assert client.put(path, json={**request, 'date': '2026-01-02'}).status_code == 422
        changed = client.put(path, json=request)
        assert changed.status_code == 200 and changed.json()['date'] == data['date']
        assert client.put(path, json=request).json() == changed.json()
        assert client.put(path, json={**request, 'reason': 'Outro motivo'}).status_code == 409
        only_reversed = client.get(listing, params={'start': '2026-02-01', 'end': '2026-02-10'}).json()
        assert only_reversed[0]['reversal_date'] == request['date']
        statement = f'/api/v1/portfolios/{destination}/cash-statement?start=2026-02-01&end=2026-02-10&format=csv'
        csv = client.get(statement)
        assert csv.status_code == 200 and csv.headers['cache-control'] == 'private, no-store'
        assert f'CONVERSION_REVERSAL,{reversal},,-79.00000000' in csv.text
    finally:
        with Session.begin() as db:
            db.execute(delete(CashConversion).where(CashConversion.id == identifier))
            db.execute(delete(Portfolio).where(Portfolio.id == destination))


def test_rate_limit_returns_429_and_expires():
    from collections import deque
    from time import monotonic
    from atlas.main import requests

    with TestClient(app, client=('rate-limit-test', 5000)) as limited:
        requests['rate-limit-test'] = deque([monotonic()] * 120)
        try:
            assert limited.get('/api/v1/health').status_code == 429
            requests['rate-limit-test'] = deque([monotonic() - 61] * 120)
            assert limited.get('/api/v1/health').status_code == 200
        finally:
            requests.pop('rate-limit-test', None)


def test_instrument_history_expands_and_reports_gaps(monkeypatch):
    from atlas.main import provider

    async def prices(symbol, start, end):
        assert start < '2020-01-01'
        return [{'date': '2020-02-01', 'close': '120', 'adjusted_close': '120'},
                {'date': '2020-02-20', 'close': '123', 'adjusted_close': '123'}]

    monkeypatch.setattr(provider, 'prices', prices)
    response = client.get('/api/v1/instruments/AMD.US/prices?end=2025-01-01')
    assert response.status_code == 200, response.text
    coverage = response.json()['coverage']
    assert coverage['first'] == '2020-02-01'
    assert coverage['gaps'][0]['days_without_observations'] == 18

def test_received_dividend_retry_and_aggregation():
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import DividendPayment

    seed()
    request_id = str(uuid4())
    body = {'request_id': request_id, 'instrument_id': 'AMD.US', 'payment_date': '2026-01-06',
            'received_amount': '2.715', 'withheld_tax': '0.285', 'currency': 'USD'}
    try:
        assert client.post('/api/v1/portfolios/aggregated/dividend-payments', json=body).status_code == 422
        for _ in range(2):
            response = client.post('/api/v1/portfolios/demo/dividend-payments', json=body)
            assert response.status_code == 201, response.text
            assert response.json()['id'] == request_id
        altered = {**body, 'received_amount': '3'}
        assert client.post('/api/v1/portfolios/demo/dividend-payments', json=altered).status_code == 409
        result = client.get('/api/v1/portfolios/aggregated/dividend-payments?start=2026-01-06&end=2026-01-06')
        assert [row['id'] for row in result.json()['data'] if row['id'] == request_id] == [request_id]
    finally:
        with Session.begin() as db:
            db.execute(delete(DividendPayment).where(DividendPayment.id == request_id))

def test_gbp_valuation_joins_reference_rates_on_the_same_day(monkeypatch):
    from decimal import Decimal
    from atlas import instrument_routes, market_services, valuation_routes

    async def prices(db, symbol, start, end, *, allow_partial_cache=False):
        assert symbol == 'AMD.US'
        return {'data': [{'date': '2026-07-13', 'close': '250', 'adjusted_close': '250'},
                         {'date': '2026-07-14', 'close': '275', 'adjusted_close': '275'}],
                'source': 'EODHD', 'stale': False, 'fetched_at': '2026-07-14T21:00:00+00:00',
                'coverage': {'first': '2026-07-13', 'last': '2026-07-14', 'requested_start': start,
                             'partial': False, 'missing_sessions': []}}

    async def reference(unit, start, end):
        rates = [{'date': '2026-07-13', 'close': '1.25' if unit == 'USD' else '0.8'}]
        if unit == 'GBP':
            rates.append({'date': '2026-07-14', 'close': '0.9'})
        return rates

    seed()
    monkeypatch.setattr(valuation_routes, 'get_prices', prices)
    monkeypatch.setattr(instrument_routes, 'get_prices', prices)
    monkeypatch.setattr(market_services, 'reference_rates', reference)
    request = '?start=2026-07-13&end=2026-07-14&currency=GBP'
    response = client.get('/api/v1/portfolios/demo/history' + request)
    assert response.status_code == 200, response.text
    result = response.json()
    assert 'BCE' in result['source']
    assert [Decimal(row['value']) for row in result['data']] == [Decimal('160'), Decimal('176')]
    assert result['data'][1]['fx'] == {'pair': 'USDGBP', 'date': '2026-07-13', 'rate': '0.64', 'forward_filled': True}
    assert Decimal(result['open_position_gain']) == Decimal('32.9792')
    assert Decimal(result['open_position_return']) == Decimal('32.9792') / Decimal('143.0208')
    benchmark = client.get('/api/v1/instruments/AMD.US/benchmark' + request)
    assert benchmark.status_code == 200, benchmark.text
    assert benchmark.json()['missing_fx'] == ['2026-07-14']
    exported = client.get('/api/v1/portfolios/demo/valuation-series.csv' + request)
    assert exported.status_code == 200, exported.text
    assert 'USDGBP' in exported.text and 'BCE' in exported.text


def test_real_db_history_with_mocked_provider(monkeypatch):
    from uuid import uuid4
    from sqlalchemy import delete
    from atlas.db import CashCheckpoint
    from atlas.main import provider
    async def prices(symbol,start,end):
        if symbol=='EURUSD.FOREX':
            return [{'date':'2026-01-02','close':'1.2','adjusted_close':'1.2'}]
        return [{'date':'2026-01-02','close':'240','adjusted_close':'240'}]
    monkeypatch.setattr(provider,'prices',prices)
    result=client.get('/api/v1/portfolios/demo/history?start=2025-12-01&end=2026-01-04&currency=EUR&include_components=true')
    assert result.status_code==200, result.text
    rows=result.json()['data']
    assert len(rows)==3 and rows[0]['date']=='2026-01-02'
    from decimal import Decimal
    assert Decimal(rows[0]['value'])==Decimal('200')
    assert rows[1]['forward_filled']
    assert result.json()['position_valuations']['AMD.US']['price_date'] == '2026-01-02'
    assert Decimal(result.json()['open_position_gain']).quantize(Decimal('0.01')) == Decimal('13.78')
    assert len(result.json()['valuation_components']) == 2
    capabilities = client.get('/api/v1/instruments/AMD.US/data-capabilities').json()['providers'][0]['categories']
    assert capabilities['eod']['status'] == capabilities['fx']['status'] == 'observed'
    assert capabilities['eod']['coverage']['from'] <= '2026-01-02' <= capabilities['eod']['coverage']['through']
    benchmark = client.get('/api/v1/instruments/AMD.US/benchmark?start=2026-01-02&end=2026-01-04&currency=EUR')
    assert benchmark.status_code == 200, benchmark.text
    assert benchmark.json()['basis'] == 'eod_adjusted_close'
    [observation] = benchmark.json()['data']
    assert Decimal(observation['value']) == Decimal('200') and observation['fx_date'] == '2026-01-02'
    stats = client.get('/api/v1/portfolios/demo/performance-analytics?start=2026-01-02&end=2026-01-04&currency=EUR&reference=AMD.US')
    assert stats.status_code == 200, stats.text
    assert stats.json()['monthly'][0]['status'] == 'partial'
    assert stats.json()['volatility']['samples'] == 0
    assert stats.json()['beta']['minimum_samples'] == 60 and stats.json()['beta']['value'] is None
    coverage = client.get('/api/v1/portfolios/demo/valuation-coverage?currency=EUR')
    assert coverage.status_code == 200, coverage.text
    assert coverage.json()['last_complete'] == '2026-01-06'
    assert [(row['instrument'], row['last_known_weight']) for row in coverage.json()['missing']] == [('AMD.US', '1')]
    unavailable = client.get('/api/v1/portfolios/demo/total-performance?end=2026-01-04').json()
    assert unavailable['data'] == []
    assert unavailable['return_coverage']['missing_openings'] == [{'account': 'demo', 'currency': 'USD'}]
    checkpoint = str(uuid4())
    try:
        saved = client.post('/api/v1/portfolios/demo/cash-checkpoints', json={'request_id': checkpoint,
            'date': '2026-01-01', 'kind': 'OPENING', 'currency': 'USD', 'amount': '1000'})
        assert saved.status_code == 201, saved.text
        total = client.get('/api/v1/portfolios/demo/total-performance?end=2026-01-04')
        assert total.status_code == 200, total.text
        assert Decimal(total.json()['data'][-1]['value']) == Decimal('1016.53')
        assert total.json()['return_coverage']['cash_from'] == '2026-01-01'
        assert total.json()['return_coverage']['cash_cutoff_applied']
        assert [row['date'] for row in total.json()['money_weighted']['flows']] == ['2026-01-01', '2026-01-04']
        converted = client.get('/api/v1/portfolios/demo/total-performance?start=2026-01-02&end=2026-01-04&currency=EUR')
        assert converted.status_code == 200, converted.text
        assert converted.json()['return_coverage']['fx_carried_days'] == ['2026-01-03', '2026-01-04']
        custom = client.get('/api/v1/portfolios/demo/total-performance?start=2026-01-03&end=2026-01-04')
        assert custom.status_code == 200, custom.text
        assert [row['date'] for row in custom.json()['data']] == ['2026-01-03', '2026-01-04']
        assert client.get('/api/v1/portfolios/demo/total-performance?start=2026-01-05&end=2026-01-04').status_code == 422
        export = client.get('/api/v1/portfolios/demo/valuation-series.csv?start=2026-01-03&end=2026-01-04&currency=EUR')
        assert export.status_code == 200 and export.headers['cache-control'] == 'no-store'
        from csv import DictReader
        rows = list(DictReader(export.text.splitlines()))
        assert len(rows) == 2 and rows[0]['date'] == '2026-01-03'
        assert Decimal(rows[0]['value']) == Decimal('200')
        assert rows[0]['currency'] == 'EUR' and rows[0]['method'] == 'raw_close'
        assert rows[0]['source'] == 'EODHD' and rows[0]['source_dates'] == '2026-01-02'
        assert rows[0]['fx_date'] == '2026-01-02' and rows[0]['fx_rate'] == '1.2'
        assert rows[0]['forward_filled'] == 'true'
        wealth_export = client.get('/api/v1/portfolios/demo/valuation-series.csv?start=2026-01-03&end=2026-01-04&scope=total')
        assert wealth_export.status_code == 200, wealth_export.text
        [first, last] = list(DictReader(wealth_export.text.splitlines()))
        assert first['method'] == 'raw_close_and_cash_ledger' and Decimal(last['value']) == Decimal('1016.53')
    finally:
        with Session.begin() as db:
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.id == checkpoint))
    from atlas.db import Cache
    with Session.begin() as db:
        for row in db.scalars(select(Cache)):
            db.delete(row)
