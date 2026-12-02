from fastapi import APIRouter
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import Response
from sqlalchemy.orm import Session as DBSession
from typing import Literal
from .report_contracts import AnalyticsReport, CSV_RESPONSE, TotalPerformanceReport
from .cash import cash_legs
from .cash_report_routes import account_cash
from .dependencies import db_session, interval, portfolio
from .engine import FxLookup, IncompleteData
from .instrument_routes import benchmark
from .market_services import DailyCurrency, daily_fx
from .performance import (
    change_currency,
    external_legs,
    money_weighted_return,
    simple_return,
    total_wealth,
    valuation_csv,
    weighted_time_return,
)
from .provider import ProviderError
from .risk import annual_returns, daily_index, monthly_returns, performance_risk
from .valuation_routes import evaluation_period, get_history, valuation_source


router = APIRouter(tags=['Performance'])


@router.get('/api/v1/portfolios/{pid}/total-performance', response_model=TotalPerformanceReport, response_model_exclude_unset=True)
async def total_performance(pid: str, currency: DailyCurrency = 'USD',
                            period: Literal['1M', '3M', 'YTD', '1A', 'max'] = 'max',
                            end: date = Query(default_factory=date.today), db: DBSession = Depends(db_session),
                            *, start: date | None = None):
    portfolio(pid, db)
    if period == 'YTD':
        preset_start = end.replace(month=1, day=1)
    else:
        window = {'1M': 30, '3M': 90, '1A': 365, 'max': 3660}[period]
        preset_start = date.fromordinal(max(1, end.toordinal() - window))
    requested_start = start or preset_start
    interval(requested_start, end)
    checkpoints, operations, payments, entries, conversions, settlements = account_cash(db, pid, end)
    openings = {(row.portfolio_id, row.currency): row for row in checkpoints if row.kind == 'OPENING'}
    legs = [(key, day, amount) for key, day, amount in cash_legs(operations, payments, entries, conversions, settlements)
            if pid in (key[0], 'aggregated') and day <= end]
    missing = {key for key, _, _ in legs} - openings.keys()
    coverage = {'missing_openings': [{'account': account, 'currency': unit} for account, unit in sorted(missing)]}

    def unavailable(warning):
        return {'data': [], 'source': 'EODHD', 'period': evaluation_period(requested_start, end, []),
                'warning': warning, 'return_coverage': coverage}

    if not openings or missing:
        return unavailable('Regista o saldo de abertura de cada conta e moeda com movimentos para calcular o desempenho total.')
    first = max(row.date for row in openings.values())
    start = max(requested_start, first)
    coverage['cash_from'] = first
    coverage['cash_cutoff_applied'] = first > requested_start
    external = [leg for leg in external_legs(pid, entries, conversions) if leg[0] <= end]
    units = {unit for (_, unit) in openings} | {unit for _, unit, _ in external}
    try:
        fx, metadata = await daily_fx(db, units, currency, start - timedelta(days=4), end)
    except (ProviderError, IncompleteData) as error:
        coverage['fx_unavailable'] = str(error)
        return unavailable('Desempenho total indisponível por falta de câmbio para o caixa ou os fluxos.')
    if any(item['stale'] for item in metadata):
        coverage['fx_unavailable'] = 'As observações disponíveis estão em cache desatualizada.'
        return unavailable('Desempenho total indisponível por falta de câmbio atualizado.')
    securities = await get_history(pid, start, end, currency, db=db) if operations else {'data': [], 'series': []}
    flows = defaultdict(lambda: [Decimal(0), Decimal(0)])
    flow_fx = FxLookup(fx)
    carried_fx_days = set()
    try:
        for day, unit, amount in external:
            if start < day <= end:
                converted = change_currency(abs(amount), unit, currency, day, flow_fx)
                if amount and unit != currency and flow_fx.quote(day, unit, currency).carried:
                    carried_fx_days.add(day)
                flows[day][0 if amount > 0 else 1] += converted
        wealth = total_wealth(openings, legs, securities['data'], start, end, currency, fx)
    except IncompleteData as error:
        coverage['fx_unavailable'] = str(error)
        return unavailable('Desempenho total indisponível sem o câmbio correspondente às datas.')
    carried_fx_days.update(row['date'] for row in wealth if any(rate.get('forward_filled') for rate in
        [*row.get('fx_rates', (row.get('fx', {}),)), *row.get('cash_fx_rates', (row.get('cash_fx', {}),))]))
    coverage['fx_carried_days'] = sorted(carried_fx_days)
    twr = weighted_time_return(wealth, flows)
    series = [*securities['series'], *metadata]
    return jsonable_encoder({'data': wealth, 'end_of_day_twr_series': twr, 'series': series,
        'source': valuation_source(series) + ' e caixa registado', 'scope': 'total', 'money_weighted': money_weighted_return(wealth, flows),
        'simple_return': simple_return(wealth, flows, partial_period=coverage['cash_cutoff_applied'] or
                                       any(item.get('stale') for item in series)),
        'period': evaluation_period(requested_start, end, wealth), 'return_coverage': coverage},
        custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/performance-analytics', response_model=AnalyticsReport, response_model_exclude_unset=True)
async def portfolio_analytics(pid: str, start: date, end: date, currency: DailyCurrency = 'USD',
                              scope: Literal['securities', 'total'] = 'securities',
                              reference: str | None = Query(default=None, pattern=r'^[A-Za-z0-9^_.-]{1,80}$'),
                              db: DBSession = Depends(db_session)):
    interval(start, end)
    calculation_start = start - timedelta(days=1) if start > date.min and (end - start).days < 3660 else start
    if scope == 'total':
        result = await total_performance(pid, currency=currency, start=calculation_start, end=end, db=db)
    else:
        result = await get_history(pid, start=calculation_start, end=end, currency=currency, db=db)
    valuations, factors = daily_index(result['data'], result.get('end_of_day_twr_series', []))
    reference_values = None
    reference_error = None
    reference_source = None
    reference_missing = []
    if reference:
        reference_values = {}
        try:
            comparison = await benchmark(reference, start, end, currency, db)
            if comparison['stale']:
                raise IncompleteData('A referência tem observações em cache desatualizadas.')
            reference_source = comparison['source']
            reference_missing = [date.fromisoformat(day) for day in comparison['missing_fx']]
            reference_values = {date.fromisoformat(row['date']): Decimal(row['value']) for row in comparison['data']}
        except (ProviderError, IncompleteData) as error:
            reference_error = str(error)
    risk = performance_risk(valuations, factors, start, end, reference_values, reference_missing)
    return jsonable_encoder({'monthly': monthly_returns(valuations, factors, start, end),
                            'annual': annual_returns(valuations, factors, start, end), **risk, 'source': result['source'],
                             'currency': currency, 'reference': reference, 'reference_error': reference_error,
                             'reference_source': reference_source, 'reference_missing': reference_missing,
                             'warning': result.get('warning'), 'stale': any(row.get('stale') for row in result.get('series', []))},
                            custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/valuation-series.csv', response_class=Response, responses=CSV_RESPONSE)
async def export_valuation_series(pid: str, start: date, end: date, currency: DailyCurrency = 'USD',
                                  scope: Literal['securities', 'total'] = 'securities', db: DBSession = Depends(db_session)):
    if scope == 'total':
        result = await total_performance(pid, currency=currency, start=start, end=end, db=db)
    else:
        result = await get_history(pid, start=start, end=end, currency=currency, db=db)
    if not result['data']:
        raise HTTPException(422, result.get('warning', 'Sem avaliações para exportar neste intervalo.'))
    stale = any(series.get('stale') for series in result.get('series', []))
    return Response(valuation_csv(result['data'], currency, scope, result['source'], stale=stale), media_type='text/csv',
                    headers={'Content-Disposition': 'attachment; filename="atlas-avaliacoes.csv"',
                             'Cache-Control': 'no-store'})
