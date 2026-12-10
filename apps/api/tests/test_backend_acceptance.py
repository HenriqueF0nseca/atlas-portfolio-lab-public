from datetime import date, timedelta
from csv import DictReader
from decimal import Decimal
from io import StringIO
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from atlas.db import DividendLink, DividendPayment, ImportBatch, Instrument, Portfolio, Session, Transaction, TransactionReceipt, TransactionRevision, seed
from atlas.main import app


def test_two_accounts_import_sell_correct_retry_reverse_and_export():
    seed()
    accounts = []
    root = '/api/v1/portfolios'
    base = {'instrument_id': 'AMD.US', 'currency': 'USD'}
    with TestClient(app, client=(str(uuid4()), 5000)) as client:
        def import_buy(account, quantity, price):
            path = f'{root}/{account}/imports'
            payload = {'request_id': str(uuid4()), 'transactions': [
                {**base, 'date': '2026-01-03', 'side': 'BUY', 'quantity': quantity, 'price': price},
            ]}
            preview = client.post(path + '/preview', json=payload).raise_for_status().json()
            assert not preview['errors']
            client.post(path, json={**payload, 'preview_token': preview['preview_token']}).raise_for_status()
            return payload['request_id']

        def position(account):
            return client.get(f'{root}/{account}/positions?as_of=2026-01-04').raise_for_status().json()['AMD.US']

        try:
            for name in ('USD', 'EUR'):
                created = client.post(root, json={'name': name}).raise_for_status().json()
                accounts.append(created['id'])
            a, b = accounts
            trades_path = f'{root}/{a}/transactions'
            client.post(trades_path, json={**base, 'date': '2026-01-02', 'side': 'BUY',
                                           'quantity': '3', 'price': '100', 'fees': '3'}).raise_for_status()
            batch_id = import_buy(a, '1', '200')
            import_buy(b, '2', '70')
            sale = {**base, 'date': '2026-01-04', 'side': 'SELL', 'quantity': '1', 'price': '150',
                    'fees': '2', 'request_id': str(uuid4())}
            receipt = client.post(trades_path, json=sale).raise_for_status().json()
            client.patch(f'{trades_path}/{receipt["id"]}', json={
                'version': 1, 'reason': 'Comissão fictícia corrigida', 'date': sale['date'],
                'quantity': '1', 'price': '150', 'fees': '3',
            }).raise_for_status()
            assert client.post(trades_path, json=sale).raise_for_status().json() == receipt
            assert Decimal(position(a)['cost']) == Decimal('377.25')
            reversal = f'{root}/{a}/imports/{batch_id}/reversal'
            assert client.get(reversal + '-preview').raise_for_status().json()['allowed']
            client.put(reversal, json={'reason': 'Extrato fictício duplicado'}).raise_for_status()
            assert Decimal(position(a)['quantity']) == 2 and Decimal(position(a)['cost']) == 202
            assert Decimal(position(b)['quantity']) == 2 and Decimal(position(b)['cost']) == 140
            assert Decimal(position('aggregated')['cost']) == Decimal('565.47')
            [realized] = client.get(f'{root}/{a}/realized-sales?end=2026-01-04').raise_for_status().json()['data']
            assert Decimal(realized['gain']) == 46
            rows = client.get(f'{root}/{a}/exports/transactions').raise_for_status().json()['data']
            assert len(rows) == 2 and Decimal(rows[-1]['fees']) == 3
            assert all(row['portfolio_id'] == a for row in rows)
        finally:
            with Session.begin() as db:
                ids = select(Transaction.id).where(Transaction.portfolio_id.in_(accounts))
                db.execute(delete(TransactionReceipt).where(TransactionReceipt.transaction_id.in_(ids)))
                db.execute(delete(TransactionRevision).where(TransactionRevision.transaction_id.in_(ids)))
                db.execute(delete(ImportBatch).where(ImportBatch.portfolio_id.in_(accounts)))
                db.execute(delete(Transaction).where(Transaction.portfolio_id.in_(accounts)))
                db.execute(delete(Portfolio).where(Portfolio.id.in_(accounts)))


def test_projection_keeps_historical_entitlement_and_limits_announced_horizon(monkeypatch):
    from atlas import dividend_routes as api
    from atlas import dividend_metrics as metrics

    seed()
    account, symbol = str(uuid4()), 'PROJECTEST.US'
    today = date.today()
    day = lambda offset: (today + timedelta(days=offset)).isoformat()
    path = f'/api/v1/portfolios/{account}'

    def event(ex_day, payment_day, amount):
        return {'date': day(ex_day), 'payment_date': day(payment_day), 'amount_per_share': amount,
                'adjusted_per_share': amount, 'currency': 'USD', 'period': 'Quarterly', 'distribution_type': 'regular'}

    unknown_amount = None

    async def dividends(db, timeline, listing, start, end, *, revisions=None):
        if revisions is not None and listing == 'AMD.US':
            revisions.append({'instrument': listing, 'source': 'EODHD', 'date': day(-7), 'currency': 'USD',
                'field': 'payment_date', 'previous': day(6), 'current': day(7),
                'observed_at': day(0) + 'T12:00:00Z', 'previous_observed_at': day(-1) + 'T12:00:00Z'})
        return ([event(-7, 7, '1.25'), event(-6, 366, '2')] if listing == 'AMD.US'
                else [event(-8, 8, unknown_amount), event(-15, -10, '0.50')]), False

    async def cache(db, key, fetch, ttl, **kwargs):
        return {'data': [day(12)], 'stale': False}

    monkeypatch.setattr(api, 'listing_dividends', dividends)
    monkeypatch.setattr(api, 'cached', cache)
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Previsão fictícia'))
        db.add(Instrument(id=symbol, name='Ativo fictício', exchange='US', currency='USD'))
    with TestClient(app, client=(account, 5000)) as client:
        try:
            for instrument, side, offset, quantity in (
                ('AMD.US', 'BUY', -40, '2'), ('AMD.US', 'SELL', -3, '2'), (symbol, 'BUY', -30, '3'),
            ):
                client.post(path + '/transactions', json={'instrument_id': instrument, 'side': side,
                    'date': day(offset), 'quantity': quantity, 'price': '100', 'currency': 'USD'}).raise_for_status()
            result = client.get(path + '/dividend-projection').raise_for_status().json()
            assert [(entry['instrument'], entry['field'], entry['current']) for entry in result['revisions']] == [
                ('AMD.US', 'payment_date', day(7))]
            announced, incomplete, calendar = result['scheduled']
            assert announced['instrument'] == 'AMD.US' and announced['payment_date'] == day(7)
            assert announced['quantity_basis'] == 'eligible_position' and Decimal(announced['amount']) == Decimal('2.50')
            assert incomplete['payment_date'] == day(8) and incomplete['amount'] is None
            assert incomplete['status'] == 'date_announced' and incomplete['source'] == 'EODHD'
            assert calendar['quantity_basis'] == 'current_position' and calendar['quantity'] == '3.00000000'
            assert result['forecast_through'] == day(365)
            [trailing] = result['data']
            assert trailing['instrument'] == symbol and Decimal(trailing['annual_estimate']) == Decimal('1.50')
            scenario = client.get(path + '/dividend-projection?scenario_years=3&growth_percent=5').raise_for_status().json()
            assert scenario['scenario']['excluded'] == {symbol: 'incomplete'}
            assert scenario['scenario']['annual'] == []
            assert scenario['scheduled'] == result['scheduled']
            assert client.get(path + '/dividend-projection?scenario_years=11').status_code == 422
            report = client.get(path + '/dividend-projection?include_metrics=true').raise_for_status().json()['metrics']
            assert report['yields'] == [{'instrument': symbol, 'basis_issue': 'incomplete'}]
            assert not report['growth']['complete']

            async def closing_prices(db, listing, start, end):
                assert listing == symbol
                return {'data': [{'date': day(-2), 'close': '200'}], 'coverage': {'missing_sessions': []},
                        'source': 'FIXTURE', 'stale': False}

            monkeypatch.setattr(metrics, 'get_prices', closing_prices)
            unknown_amount = '0.50'
            for offset, amount in [(-729, '2'), (-1, '3')]:
                client.post(path + '/dividend-payments', json={'request_id': str(uuid4()), 'instrument_id': 'AMD.US',
                    'payment_date': day(offset), 'currency': 'USD', 'received_amount': amount}).raise_for_status()
            report = client.get(path + '/dividend-projection?include_metrics=true').raise_for_status().json()['metrics']
            [row] = report['yields']
            assert Decimal(row['annual_estimate']) == 3 and Decimal(row['cost']) == 300
            assert Decimal(row['current_yield']) == Decimal('.005') and Decimal(row['yield_on_cost']) == Decimal('.01')
            assert row['market_date'] == day(-2) and row['market_source'] == 'FIXTURE'
            [growth] = report['growth']['rows']
            assert report['growth']['complete'] and Decimal(growth['growth']) == Decimal('.5')
        finally:
            with Session.begin() as db:
                db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
                db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
                db.execute(delete(Portfolio).where(Portfolio.id == account))
                db.execute(delete(Instrument).where(Instrument.id == symbol))


def test_asset_position_keeps_native_currency_gains_and_current_display_fx_separate(monkeypatch):
    from atlas import trade_routes
    from atlas import valuation_routes as api

    account, empty = str(uuid4()), str(uuid4())
    symbol = 'POSITIONTEST.US'
    today = date.today()
    day = lambda offset: (today + timedelta(days=offset)).isoformat()

    async def inputs(db, ledger, start, end, currency, timeline, **options):
        assert {row.instrument_id for row in ledger} == {symbol}
        return {symbol: [{'date': day(-1), 'close': '120'}]}, {'EURUSD': [{'date': day(-1), 'close': '1.2'}]}, [
            {'instrument': symbol, 'source': 'FIXTURE', 'stale': False}], {}

    monkeypatch.setattr(api, 'valuation_inputs', inputs)

    async def fee_fx(db, listing, start, end, *, commit):
        assert listing == 'EURUSD.FOREX'
        return {'data': [{'date': end.isoformat(), 'close': '1.2'}], 'stale': False}

    monkeypatch.setattr(trade_routes, 'get_prices', fee_fx)

    async def profiles(pid, as_of, db):
        return {'profiles': {}, 'listings': {symbol: {'kind': 'ADR'}}, 'stale': []}

    monkeypatch.setattr(api, 'allocation_profiles', profiles)
    with Session.begin() as db:
        db.add_all([Portfolio(id=account, name='Posição fictícia'), Portfolio(id=empty, name='Outra carteira'),
                    Instrument(id=symbol, name='ADR fictício', exchange='US', currency='USD', instrument_type='ADR')])
    root = f'/api/v1/portfolios/{account}'
    with TestClient(app, client=(account, 5000)) as client:
        try:
            for side, offset, quantity, price in [('BUY', -10, '3', '100'), ('SELL', -3, '1', '130')]:
                fee = {'fees': '3'} if side == 'BUY' else {'fees': '2', 'fee_currency': 'EUR'}
                client.post(root + '/transactions', json={'instrument_id': symbol, 'side': side, 'date': day(offset),
                    'quantity': quantity, 'price': price, 'currency': 'USD', **fee}).raise_for_status()
            client.post(root + '/dividend-payments', json={'request_id': str(uuid4()), 'instrument_id': symbol,
                'payment_date': day(-2), 'currency': 'EUR', 'received_amount': '1.25'}).raise_for_status()
            asset = f'/instruments/{symbol}/position?currency=EUR'
            report = client.get(root + asset).raise_for_status().json()
            assert report['instrument_type'] == 'ADR' and report['listing_currency'] == 'USD'
            assert Decimal(report['position']['quantity']) == 2 and Decimal(report['position']['cost']) == 202
            assert Decimal(report['valuation']['local_value']) == 240 and Decimal(report['unrealized']) == 38
            assert Decimal(report['realized']['USD']) == Decimal('26.6') and Decimal(report['dividends']['EUR']) == Decimal('1.25')
            assert Decimal(report['converted']['value']) == 200 and report['converted']['fx']['date'] == day(-1)
            assert [row['side'] for row in report['transactions']] == ['SELL', 'BUY']
            costs = client.get(root + '/allocation-costs?currency=EUR').raise_for_status().json()
            assert {unit: Decimal(amount) for unit, amount in costs['commissions'].items()} == {'USD': 3, 'EUR': 2}
            assert costs['coverage'] == 'carried' and Decimal(costs['exchange_exposure']['USD']['value']) == 200
            other = client.get(f'/api/v1/portfolios/{empty}' + asset).raise_for_status().json()
            assert other['position'] is None and other['dividends'] == {} and other['transactions'] == []
        finally:
            with Session.begin() as db:
                db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
                db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
                db.execute(delete(Portfolio).where(Portfolio.id.in_([account, empty])))
                db.execute(delete(Instrument).where(Instrument.id == symbol))


def test_received_dividend_reconciles_on_receipt_month_and_keeps_unknown_tax(monkeypatch):
    from atlas import dividend_routes as api
    from atlas.dividends import event_key

    seed()
    account = str(uuid4())
    path = f'/api/v1/portfolios/{account}'
    announced = {'date': '2026-01-15', 'payment_date': '2026-01-31', 'amount_per_share': '1.25',
                 'adjusted_per_share': '1.25', 'currency': 'USD', 'period': 'Quarterly', 'distribution_type': 'regular'}

    async def distributions(db, timeline, symbol, start, end, **kwargs):
        return [announced], False

    monkeypatch.setattr(api, 'listing_dividends', distributions)
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Dividendos fictícios por data de recebimento'))
    with TestClient(app, client=(account, 5000)) as client:
        try:
            client.post(path + '/transactions', json={'instrument_id': 'AMD.US', 'side': 'BUY',
                'date': '2026-01-02', 'quantity': '2', 'price': '100', 'currency': 'USD'}).raise_for_status()
            paid = {'instrument_id': 'AMD.US', 'payment_date': '2026-02-01', 'currency': 'USD', 'received_amount': '2.50'}
            zero = client.post(path + '/dividend-payments', json={**paid, 'withheld_tax': '0'}).raise_for_status().json()
            client.post(path + '/dividend-payments', json={**paid, 'payment_date': '2026-02-10',
                'received_amount': '1'}).raise_for_status()
            queue = client.get(path + '/dividend-reconciliation?start=2026-02-01&end=2026-02-28').raise_for_status().json()
            [candidate] = next(row for row in queue if row['payment']['id'] == zero['id'])['candidates']
            assert not candidate['same_date'] and candidate['same_currency']
            assert Decimal(candidate['eligible_quantity']) == 2 and candidate['eligible_as_of'] == '2026-01-14'
            client.put(path + '/dividend-reconciliation/' + zero['id'], json={
                'event_key': event_key(announced), 'reviewer': 'Revisão fictícia',
            }).raise_for_status()
            yearly = client.get(path + '/dividend-payments?start=2026-01-01&end=2026-02-28').raise_for_status().json()
            assert set(yearly['monthly_amounts']) == {'2026-02'}
            totals = yearly['monthly_amounts']['2026-02']['USD']
            assert Decimal(totals['net']) == Decimal('3.50') and totals['missing_tax'] == 1 and totals['gross'] is None
            asset = client.get(path + '/instruments/AMD.US/dividends?start=2026-01-01').raise_for_status().json()
            [event] = asset['data']
            assert event['payment_date'] == '2026-01-31'
            assert event['payment_records'][0]['payment_date'] == '2026-02-01'
            assert Decimal(event['withheld_tax']) == 0
            export = client.get(path + '/exports/dividend-payments?format=csv&year=2026').raise_for_status().text
            rows = list(DictReader(StringIO(export)))
            assert sum(Decimal(row['received_amount']) for row in rows) == Decimal(totals['net'])
            assert {row['tax_status'] for row in rows} == {'recorded', 'unknown'}
        finally:
            with Session.begin() as db:
                ids = select(DividendPayment.id).where(DividendPayment.portfolio_id == account)
                db.execute(delete(DividendLink).where(DividendLink.payment_id.in_(ids)))
                db.execute(delete(DividendPayment).where(DividendPayment.portfolio_id == account))
                db.execute(delete(Transaction).where(Transaction.portfolio_id == account))
                db.execute(delete(Portfolio).where(Portfolio.id == account))
