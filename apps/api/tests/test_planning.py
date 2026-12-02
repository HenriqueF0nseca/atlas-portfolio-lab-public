from decimal import Decimal

from fastapi.testclient import TestClient

from atlas.main import app


def test_plan_keeps_nominal_balances_inflation_and_monthly_cash_flows_separate():
    with TestClient(app) as client:
        body = {'currency': 'EUR', 'initial': '1000', 'monthly': '100', 'years': 1, 'target': '1600',
                'inflation_percent': '0', 'returns_percent': ['0', '10', '-10']}
        response = client.post('/api/v1/planning/scenarios', json=body).raise_for_status().json()
        flat, growth, fall = response['scenarios']
        assert response['assumptions']['currency'] == 'EUR'
        assert Decimal(response['total_contributed']) == 2200
        assert flat['first_target_month'] == 6
        assert Decimal(flat['observations'][-1]['real']) == Decimal(flat['observations'][-1]['nominal']) == 2200
        assert Decimal(growth['observations'][-1]['nominal']) > 2200 > Decimal(fall['observations'][-1]['nominal'])
        body.update(monthly='0', target='2000', inflation_percent='5', returns_percent=['5', '0', '-5'])
        adjusted = client.post('/api/v1/planning/scenarios', json=body).raise_for_status().json()['scenarios'][0]
        assert Decimal(adjusted['observations'][-1]['nominal']).quantize(Decimal('.01')) == Decimal('1050.00')
        assert Decimal(adjusted['observations'][-1]['real']).quantize(Decimal('.01')) == Decimal('1000.00')
        assert adjusted['first_target_month'] is None
        body['target'] = '900'
        assert client.post('/api/v1/planning/scenarios', json=body).json()['scenarios'][0]['first_target_month'] == 0
        body['returns_percent'] = ['-100', '0', '1']
        assert client.post('/api/v1/planning/scenarios', json=body).status_code == 422
