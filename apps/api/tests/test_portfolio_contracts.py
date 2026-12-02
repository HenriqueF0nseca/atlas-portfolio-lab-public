from atlas.main import app


def test_portfolio_account_routes_declare_their_response_shapes():
    paths = app.openapi()['paths']
    account = {'$ref': '#/components/schemas/PortfolioAccount'}
    for endpoint, method in (('/api/v1/portfolios', 'get'), ('/api/v1/portfolios/order', 'put')):
        schema = paths[endpoint][method]['responses']['200']['content']['application/json']['schema']
        assert schema['type'] == 'array'
        assert schema['items'] == account
    for endpoint, method, status in (
        ('/api/v1/portfolios', 'post', '201'),
        ('/api/v1/portfolios/{pid}', 'patch', '200'),
    ):
        assert paths[endpoint][method]['responses'][status]['content']['application/json']['schema'] == account
    for method in ('get', 'put'):
        schema = paths['/api/v1/portfolios/preferences'][method]['responses']['200']['content']['application/json']['schema']
        assert schema == {'$ref': '#/components/schemas/InitialAccount'}


def test_transaction_responses_publish_exact_decimal_strings():
    contract = app.openapi()
    paths = contract['paths']
    base = '/api/v1/portfolios/{pid}/transactions'
    transaction = {'$ref': '#/components/schemas/LedgerTransaction'}
    for path, method, status in (
        (base, 'post', '201'),
        (base + '/{trade_id}', 'patch', '200'),
        (base + '/{trade_id}/void', 'put', '200'),
    ):
        assert paths[path][method]['responses'][status]['content']['application/json']['schema'] == transaction
    schema = contract['components']['schemas']['LedgerTransaction']['properties']
    for field in ('quantity', 'price', 'fees'):
        assert schema[field]['type'] == 'string'
    page = contract['components']['schemas']['TransactionPage']['properties']
    assert page['data']['items'] == transaction
