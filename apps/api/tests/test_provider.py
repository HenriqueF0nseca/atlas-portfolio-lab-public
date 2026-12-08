import asyncio
from datetime import datetime,timezone,timedelta
import httpx
import pytest
from atlas.provider import EODHD, ProviderAccessError, ProviderDataError, ProviderError, ProviderNoCoverageError, cached, fetch_once
from atlas.db import Cache, MarketProviderAttempt

def run(coro):return asyncio.run(coro)

def test_global_search_and_url_encoding():
    def response(req):
        assert req.url.host=='eodhd.com'
        assert req.url.params['api_token']=='secret'
        return httpx.Response(200,json=[{'Code':'EXTERNAL','Exchange':'XETRA','Name':'External test only','Currency':'EUR'}])
    rows=run(EODHD('secret',httpx.MockTransport(response)).search('outside portfolio'))
    assert rows[0]['id']=='EXTERNAL.XETRA'

def test_missing_key_and_search_outage():
    with pytest.raises(ProviderError):run(EODHD('').search('AMD'))
    def response(req):return httpx.Response(503)
    with pytest.raises(ProviderError):run(EODHD('secret',httpx.MockTransport(response)).search('AMD'))


def test_provider_format_failure_is_distinct_from_a_network_failure():
    def malformed(request):
        return httpx.Response(200, json={'error': 'unexpected payload'})

    def unavailable(request):
        raise httpx.ReadTimeout('test timeout', request=request)

    with pytest.raises(ProviderDataError, match='formato inválido'):
        run(EODHD('fixture', httpx.MockTransport(malformed)).search('MCD'))
    with pytest.raises(ProviderError, match='temporariamente indisponível') as failure:
        run(EODHD('fixture', httpx.MockTransport(unavailable)).search('MCD'))
    assert not isinstance(failure.value, ProviderDataError)

def test_search_can_target_one_exchange():
    def response(req):
        assert req.url.params['exchange'] == 'XETRA'
        return httpx.Response(200, json=[{'Code': 'EXAMPLE', 'Exchange': 'XETRA', 'Name': 'Fixture', 'Currency': 'EUR'}])

    assert run(EODHD('secret', httpx.MockTransport(response)).search('EXAMPLE', exchange='XETRA'))[0]['id'] == 'EXAMPLE.XETRA'

def test_exchange_catalog_preserves_provider_code_and_denomination():
    def response(req):
        assert req.url.path == '/api/exchange-symbol-list/US'
        return httpx.Response(200, json=[{'Code': 'EXAMPLE', 'Exchange': 'NASDAQ', 'Name': 'Fixture', 'Currency': 'USD'}])

    listings = run(EODHD('secret', httpx.MockTransport(response)).exchange_listings('US'))
    assert listings == [{'id': 'EXAMPLE.US', 'name': 'Fixture', 'currency': 'USD', 'exchange': 'US'}]

def test_invalid_prices():
    def response(req):return httpx.Response(200,json=[{'date':'2026-01-02','close':-1}])
    with pytest.raises(ProviderError):run(EODHD('secret',httpx.MockTransport(response)).prices('AMD.US','2026-01-02','2026-01-03'))


def test_daily_duplicates_null_prices_and_no_coverage_are_distinct():
    async def scenario():
        rows = [{'date': '2026-01-02', 'close': '100', 'adjusted_close': '98', 'volume': -1}]
        async def reply(request):
            return httpx.Response(200, json=rows) if rows else httpx.Response(404)

        adapter = EODHD('test', httpx.MockTransport(reply))
        valid = await adapter.prices('TEST.US', '2026-01-02', '2026-01-03')
        assert 'volume' not in valid[0]
        rows.append(rows[0].copy())
        with pytest.raises(ProviderDataError, match='mais de um fecho'):
            await adapter.prices('TEST.US', '2026-01-02', '2026-01-03')
        rows.pop()
        rows[0]['close'] = None
        with pytest.raises(ProviderDataError, match='EOD inválida'):
            await adapter.prices('TEST.US', '2026-01-02', '2026-01-03')
        rows.clear()
        with pytest.raises(ProviderNoCoverageError):
            await adapter.prices('TEST.US', '2026-01-02', '2026-01-03')

    run(scenario())

def test_intraday_preserves_distinct_minutes_and_rejects_duplicates():
    start = 1767362400
    rows = [{'timestamp': start, 'close': '100.12'},
            {'timestamp': start + 60, 'close': '100.15'}]
    def response(request):
        assert request.url.params['interval'] == '1m'
        return httpx.Response(200, json=rows)
    provider = EODHD('secret', httpx.MockTransport(response))
    result = run(provider.intraday('AMD.US', start, start + 120))
    assert len(result) == 2
    assert result[0]['date'] != result[1]['date']
    assert result[1]['close'] == '100.15'
    rows.append(rows[0])
    with pytest.raises(ProviderError):
        run(provider.intraday('AMD.US', start, start + 120))

def test_quote_preserves_timestamp_and_rejects_missing_price():
    def response(request):
        assert request.url.path == '/api/real-time/AMD.US'
        return httpx.Response(200, json={'close': 123.45, 'timestamp': 1767362400})
    rows = run(EODHD('secret', httpx.MockTransport(response)).quote('AMD.US'))
    assert rows[0]['price'] == '123.45'
    assert rows[0]['as_of'].endswith('+00:00')
    def invalid(request):
        return httpx.Response(200, json={'close': 'NA', 'timestamp': 'NA'})
    with pytest.raises(ProviderError):
        run(EODHD('secret', httpx.MockTransport(invalid)).quote('AMD.US'))

def test_dividends_keep_historical_per_share_value_and_missing_payment_date():
    def response(request):
        assert request.url.path == '/api/div/TEST.US'
        assert request.url.params['from'] == '2026-01-01'
        return httpx.Response(200, json=[
            {'date': '2026-02-01', 'paymentDate': None, 'unadjustedValue': 0.8, 'value': 0.4, 'currency': 'USD'},
            {'date': '2026-02-02', 'recordDate': '2026-02-03', 'paymentDate': '2026-03-01', 'value': 0.5},
        ])
    rows = run(EODHD('secret', httpx.MockTransport(response)).dividends('TEST.US', '2026-01-01', '2026-12-31'))
    assert rows[0] == {'date': '2026-02-01', 'payment_date': None, 'amount_per_share': '0.8',
                       'adjusted_per_share': '0.4', 'currency': 'USD'}
    assert rows[1]['amount_per_share'] is None
    assert rows[1]['record_date'] == '2026-02-03' and rows[1]['payment_date'] == '2026-03-01'

def test_cache_stale_and_no_fabrication():
    class DB:
        def get(self,*args):return self.row
    db=DB();db.row=Cache(key='key',payload={'data':[],'source':'EODHD'},fetched_at=(datetime.now(timezone.utc)-timedelta(days=1)).isoformat())
    async def fail():raise ProviderError('offline')
    result=run(cached(db,'key',fail))
    assert result['stale'] and result['data']==[] and result['warning']=='offline'
    assert result['cache_age_seconds'] >= 86400 and result['cache_ttl_seconds'] == 3600
    db.row=None
    with pytest.raises(ProviderError):run(cached(db,'key',fail))


@pytest.mark.parametrize(('key', 'category', 'outcome', 'error'), [
    ('intraday:1m:TEST.US', 'intraday', 'access', ProviderAccessError),
    ('quote:TEST.US', 'quote', 'no_coverage', ProviderNoCoverageError),
])
def test_price_requests_pause_after_a_confirmed_provider_refusal(monkeypatch, key, category, outcome, error):
    checked_at = datetime.now(timezone.utc)
    attempt = MarketProviderAttempt(instrument_id='TEST.US', source='EODHD', category=category,
                                    checked_at=checked_at, outcome=outcome, using_cache=False)
    row = Cache(key=key, payload={'data': [{'close': '189'}], 'source': 'EODHD'},
                fetched_at=(checked_at - timedelta(days=1)).isoformat())
    attempts = []

    class DB:
        def get(self, model, item):
            if model is Cache:
                return row
            assert model is MarketProviderAttempt
            assert item[0] == 'TEST.US' and item[2] == category
            return attempt if item[1] == 'EODHD' else None

    async def unavailable():
        attempts.append('request')
        raise error('inacessível')

    monkeypatch.setattr('atlas.provider.record_attempt', lambda *args, **kwargs: None)
    result = run(cached(DB(), key, unavailable, 60))
    assert result['data'] == row.payload['data'] and result['stale'] and result['warning_code'] == outcome
    assert attempts == []

    row = None
    with pytest.raises(error):
        run(cached(DB(), key, unavailable, 60))
    assert attempts == []

    with pytest.raises(error, match='inacessível'):
        run(cached(DB(), key, unavailable, 60, source='Twelve Data'))
    attempt.checked_at -= timedelta(minutes=16)
    with pytest.raises(error, match='inacessível'):
        run(cached(DB(), key, unavailable, 60))
    assert attempts == ['request', 'request']


def test_plan_denial_does_not_retry_and_rate_limit_pauses_following_queries(monkeypatch):
    async def no_sleep(_):
        pass
    monkeypatch.setattr(asyncio, 'sleep', no_sleep)
    for status, expected in [(403, 2), (429, 1)]:
        calls = []
        def reply(request):
            calls.append(request.url.path)
            return httpx.Response(status)
        provider = EODHD('test', httpx.MockTransport(reply))
        for query in ('AMD', 'SAP'):
            with pytest.raises(ProviderError):
                run(provider.search(query))
        assert len(calls) == expected


def test_simultaneous_waiters_share_one_market_request():
    async def scenario():
        calls = 0
        ready = asyncio.Event()

        async def fetch():
            nonlocal calls
            calls += 1
            await ready.wait()
            return [{'date': '2026-01-02', 'close': '100'}]

        waiters = [asyncio.create_task(fetch_once('quote:TEST.US', fetch)) for _ in range(5)]
        await asyncio.sleep(0)
        ready.set()
        data = await asyncio.gather(*waiters)
        assert calls == 1
        assert all(result == data[0] for result in data)

    run(scenario())


def test_provider_alerts_omit_instrument_names_and_credentials(caplog):
    from atlas.telemetry import market_event, provider_failures

    category = 'test-incident'
    with caplog.at_level('WARNING', logger='uvicorn.error'):
        for _ in range(3):
            market_event('Test provider', category, 'access', 12)
    assert sum('persistent_provider_failure' in message for message in caplog.messages) == 1
    assert all('http' not in message and 'token' not in message and 'portfolio' not in message for message in caplog.messages)
    assert provider_failures['Test provider', category] == 3
    market_event('Test provider', category, 'available', 12)
    assert provider_failures['Test provider', category] == 0


def test_provider_parallel_limit_across_independent_searches():
    from atlas.telemetry import provider_requests

    async def scenario():
        active = peak = 0

        async def respond(request):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0.01)
            active -= 1
            return httpx.Response(200, json=[])

        adapter = EODHD('test', httpx.MockTransport(respond))
        before = provider_requests['EODHD', 'search']
        await asyncio.gather(*(adapter.search(f'TEST{index}') for index in range(9)))
        assert peak == adapter.request_gate.limit == 4
        assert provider_requests['EODHD', 'search'] - before == 9

    run(scenario())


def test_split_ratios_and_partial_etf_coverage():
    payload = {'General': {'Type': 'ETF', 'UpdatedAt': '2026-01-03'}, 'ETF_Data': {
        'Top_10_Holdings': {'AMD.US': {'Assets_%': '4.5', 'Name': 'Advanced Micro Devices'}},
        'Asset_Allocation': {'Stock US': {'Net_Assets_%': '80', 'Short_%': 0}},
        'Sector_Weights': {'Technology': {'Equity_%': '50'}},
        'Market_Capitalisation': {'Mega': 40, 'Medium': 35, 'Small': None},
    }}
    def reply(request):
        if '/splits/' in request.url.path:
            return httpx.Response(200, json=[{'date': '2026-01-03', 'split': '2.000/1.000'}])
        return httpx.Response(200, json=payload)
    provider = EODHD('test', httpx.MockTransport(reply))
    assert run(provider.splits('AMD.US', '2026-01-02', '2026-01-04')) == [{'date': '2026-01-03', 'new': '2.000', 'old': '1.000'}]
    profile = run(provider.allocation_profile('TEST.US'))
    assert profile['holdings_scope'] == 'top_10' and profile['provider_updated_at'] == '2026-01-03'
    assert profile['breakdown']['sector'] == {'Technology': '40'}
    assert profile['breakdown']['capitalization'] == {'Mega': '32', 'Medium': '28'}


@pytest.mark.parametrize(('payload', 'expected'), [
    ({'General': {'IsDelisted': True, 'DelistedDate': '2026-01-05'}}, ('inactive', '2026-01-05')),
    ({'IsDelisted': True, 'DelistedDate': '0000-00-00'}, ('inactive', None)),
    ({'General': {'IsDelisted': False}}, ('active', None)),
    ({'General': {'DelistedDate': '2026-01-05'}}, ('unknown', None)),
])
def test_delisted_status_requires_explicit_provider_fields(payload, expected):
    def answer(request):
        assert request.url.path.endswith('/v1.1/fundamentals/TEST.US')
        assert request.url.params['filter'] == 'General'
        return httpx.Response(200, json=payload)

    report = run(EODHD('fixture', httpx.MockTransport(answer)).listing_status('TEST.US'))
    assert (report['status'], report['last_trading_date']) == expected


def test_daily_bars_keep_the_verified_close_and_only_complete_ohlc_groups():
    rows = [
        {'date': '2026-01-02', 'close': '105', 'adjusted_close': '103', 'open': '104',
         'high': '106', 'low': '100', 'volume': 123456},
        {'date': '2026-01-05', 'close': '107', 'adjusted_close': '105', 'open': '106', 'high': '104', 'low': '100'},
        {'date': '2026-01-06', 'close': '103', 'adjusted_close': '102', 'volume': -5},
    ]
    provider = EODHD('fixture', httpx.MockTransport(lambda request: httpx.Response(200, json=rows)))
    data = run(provider.prices('TEST.US', '2026-01-02', '2026-01-06'))
    assert data[0]['open'] == '104' and data[0]['volume'] == '123456'
    assert data[1] == {'date': '2026-01-05', 'close': '107', 'adjusted_close': '105'}
    assert data[2] == {'date': '2026-01-06', 'close': '103', 'adjusted_close': '102'}


def test_fundamentals_keep_fiscal_dates_currency_and_unknown_fields():
    def answer(request):
        assert request.url.params['filter'] == 'General,Financials,Highlights,Valuation'
        return httpx.Response(200, json={
            'General': {'HomeCategory': 'ADR Primary', 'Type': 'Common Stock', 'PrimaryTicker': 'TEST.XETRA',
                        'CurrencyCode': 'USD',
                        'Sector': 'Tecnologia', 'Industry': 'Software', 'Description': 'Empresa fictícia.',
                        'UpdatedAt': '2026-01-03', 'Listings': {
                '0': {'Code': 'TEST', 'Exchange': 'XETRA', 'Name': 'Ordinária de teste', 'Type': 'Ordinary Shares'},
                '1': {'Code': 'TEST', 'Exchange': 'LSE', 'Name': 'Classe não identificada'},
            }},
            'Highlights': {'MostRecentQuarter': '2025-09-30', 'MarketCapitalization': '180000000',
                           'DilutedEpsTTM': '-0.1', 'RevenueTTM': '120000000'},
            'Valuation': {'TrailingPE': '12.25'},
            'Financials': {'Income_Statement': {'currency_symbol': 'EUR',
                'yearly': {'2025-09-30': {'filing_date': '2025-11-20', 'totalRevenue': '120000000', 'ebitda': '2000', 'netIncome': '-100'}}}},
        })

    output = run(EODHD('fixture', httpx.MockTransport(answer)).financial_statements('TEST.US'))
    assert output['listing_class'] == 'adr'
    assert output['identity'] == {'sector': 'Tecnologia', 'industry': 'Software', 'description': 'Empresa fictícia.',
                                  'primary_ticker': 'TEST.XETRA', 'updated_at': '2026-01-03'}
    assert [row['classification'] for row in output['related_listings']] == ['ordinary', None]
    [statement] = output['statements']['Income_Statement']
    assert statement['period_end'] == '2025-09-30' and statement['filing_date'] == '2025-11-20'
    assert statement['currency'] == 'EUR' and statement['cadence'] == 'yearly'
    assert statement['values'] == {'totalRevenue': '120000000', 'grossProfit': None, 'operatingIncome': None,
                                   'ebitda': '2000', 'netIncome': '-100'}
    metrics = output['metrics']
    assert metrics['market_cap'] == {'value': '180000000', 'period': 'snapshot', 'currency': None, 'reference_quarter': None}
    assert metrics['diluted_eps'] == {'value': '-0.1', 'period': 'ttm', 'currency': None, 'reference_quarter': '2025-09-30'}
    assert metrics['trailing_pe']['value'] == '12.25'


def test_earnings_keep_reported_eps_separate_from_estimates_and_dates():
    def answer(request):
        assert request.url.params['symbols'] == 'TEST.US'
        return httpx.Response(200, json={'earnings': [
            {'code': 'TEST.US', 'date': '2026-06-30', 'report_date': '2026-07-28', 'currency': 'USD', 'actual': '1.10', 'estimate': '0.90'},
            {'code': 'TEST.US', 'date': '2026-09-30', 'report_date': '2026-11-05', 'currency': 'USD', 'estimate': '1.20'},
            {'code': 'TEST.US', 'date': '2026-10-31', 'report_date': '2026-11-15'},
            {'code': 'OTHER.US', 'report_date': '2026-10-01', 'actual': 100},
        ]})

    result = run(EODHD('fixture', httpx.MockTransport(answer)).results_calendar(
        'TEST.US', '2026-07-01', '2026-11-30', '2026-11-10'))
    assert [row['status'] for row in result] == ['scheduled', 'estimated', 'reported']
    assert result[-1]['actual_eps'] == '1.10' and result[-1]['period_end'] == '2026-06-30'
    assert result[1]['actual_eps'] is None and result[1]['estimated_eps'] == '1.20'
