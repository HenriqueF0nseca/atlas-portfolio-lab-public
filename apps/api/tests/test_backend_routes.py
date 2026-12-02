from fastapi.routing import APIRoute

from atlas.main import app


def test_business_routes_belong_to_domain_modules():
    routes = [route for route in app.routes if isinstance(route, APIRoute)]
    assert routes
    assert all(route.endpoint.__module__ != 'atlas.main' for route in routes)
    keys = [(route.path, method) for route in routes for method in route.methods]
    assert len(keys) == len(set(keys))


def test_report_and_export_contracts_are_published():
    paths = app.openapi()['paths']
    prefix = '/api/v1/portfolios/{pid}'
    reports = (
        ('history', 'get', '200', 'HistoryReport'),
        ('total-performance', 'get', '200', 'TotalPerformanceReport'),
        ('performance-analytics', 'get', '200', 'AnalyticsReport'),
        ('dividend-projection', 'get', '200', 'DividendProjectionReport'),
        ('imports/preview', 'post', '200', 'ImportPreviewReport'),
        ('imports', 'post', '201', 'ImportReceipt'),
        ('imports/{request_id}/reversal', 'put', '200', 'ReversalReceipt'),
    )
    for suffix, method, status, model in reports:
        schema = paths[f'{prefix}/{suffix}'][method]['responses'][status]['content']['application/json']['schema']
        assert schema['$ref'].endswith(f'/{model}')

    def content(path):
        return paths[path]['get']['responses']['200']['content']

    positions = content(f'{prefix}/positions')['application/json']['schema']
    assert positions['additionalProperties']['$ref'].endswith('/PositionValue')
    exports = content(f'{prefix}/exports/{{kind}}')
    assert exports['text/csv']['schema'] == {'type': 'string'}
    assert set(exports['application/json']['schema']['discriminator']['mapping']) == {
        'transactions', 'dividend-payments', 'cash-entries',
    }
    assert list(content(f'{prefix}/valuation-series.csv')) == ['text/csv']
    assert list(content('/api/v1/instruments/{symbol}/prices.csv')) == ['text/csv']
