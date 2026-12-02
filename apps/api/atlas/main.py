from collections import defaultdict, deque
from contextlib import asynccontextmanager, suppress
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException
import asyncio
import os
import time
from .cash_report_routes import router as cash_report_routes_router
from .cash_import import router as cash_import_router
from .cash_routes import router as cash_router
from .data_export_routes import router as data_export_routes_router
from .dividend_payment_routes import router as dividend_payment_router
from .dividend_routes import router as dividend_routes_router
from .engine import IncompleteData
from .error_contracts import RequestError
from .import_formats import router as import_formats_router
from .import_limits import ImportBodyLimit
from .instrument_routes import router as instrument_routes_router
from .market_refresh import MarketRefresh
from .manual_wealth import router as manual_wealth_router
from .personal_cash import router as personal_cash_router
from .price_alerts import router as price_alerts_router
from .market_services import daily_fx, get_prices, provider, twelve_data
from .operations_routes import operations_router
from .payment_notifications import router as notifications_router
from .performance_routes import router as performance_routes_router
from .planning import router as planning_router
from .portfolio_import_routes import router as portfolio_import_routes_router
from .portfolio_routes import router as portfolio_router
from .private_access import PrivateWorkspaceMiddleware, router as access_router
from .workspaces import workspace
from .provider import ProviderDataError, ProviderError, ProviderNoCoverageError
from .telemetry import request_event
from .trade_routes import router as trade_routes_router
from .valuation_routes import router as valuation_routes_router
from .dependencies import db_session as db_session


@asynccontextmanager
async def market_refresh_lifespan(app):
    interval = int(os.getenv('ATLAS_MARKET_REFRESH_SECONDS', '0'))
    if not interval:
        yield
        return
    if not 1800 <= interval <= 86400:
        raise ValueError('ATLAS_MARKET_REFRESH_SECONDS deve estar entre 1800 e 86400, ou ser 0.')

    async def close(db, symbol, start, end):
        result = await get_prices(db, symbol, start, end)
        return bool(result['data']) and not result['stale']

    async def ecb(db, start, end):
        _, series = await daily_fx(db, {'USD', 'EUR'}, 'GBP', start, end)
        return bool(series) and all(not row['stale'] for row in series)

    async def provider_fx(db, start, end):
        return await close(db, 'EURUSD.FOREX', start, end)

    currencies = [provider_fx, ecb] if provider.token else [ecb]
    task = asyncio.create_task(MarketRefresh(close if provider.token else None, currencies).run(interval))
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(
    title='Atlas Portfolio Lab',
    version='0.1.0',
    lifespan=market_refresh_lifespan,
    responses={422: {'model': RequestError}},
)


app.add_middleware(ImportBodyLimit)


app.include_router(import_formats_router)


app.include_router(portfolio_router)


app.include_router(dividend_payment_router)


app.include_router(operations_router({'EODHD': provider, 'Twelve Data': twelve_data}))


requests=defaultdict(deque)


@app.middleware('http')
async def limit(request:Request, call_next):
    name = workspace.get()
    key = request.client.host
    if name:
        key = ('workspace', name)
    elif getattr(request.state, 'owner', False):
        key = ('owner',)
    queue=requests[key]
    now=time.monotonic()
    while queue and queue[0] < now-60:
        queue.popleft()
    if len(queue)>=120:
        remaining = max(1, int(60 - (now - queue[0])) + 1)
        return JSONResponse({'detail': 'Limite de pedidos. Tente dentro de um minuto.', 'code': 'rate_limited'},
                            status_code=429, headers={'Retry-After': str(remaining)})
    queue.append(now)
    return await call_next(request)


@app.middleware('http')
async def observe(request: Request, call_next):
    start = time.monotonic()
    error_type = None
    try:
        response = await call_next(request)
    except OperationalError as error:
        error_type = type(error).__name__
        if getattr(error.orig, 'sqlstate', None) == '55P03':
            response = JSONResponse({'detail': 'Outra gravação está em curso. Tente novamente.',
                                     'code': 'write_in_progress'}, status_code=409)
        else:
            response = JSONResponse({'detail': 'Erro interno. Tente novamente.'}, status_code=500)
    except Exception as error:
        error_type = type(error).__name__
        response = JSONResponse({'detail': 'Erro interno. Tente novamente.'}, status_code=500)
    if request.url.path.startswith('/api/v1/') and request.url.path != '/api/v1/health':
        response.headers.setdefault('Cache-Control', 'private, no-store')
    route = getattr(request.scope.get('route'), 'path', 'unmatched')
    request_event(request.method, route, response.status_code, round((time.monotonic() - start) * 1000, 1), error_type)
    return response


@app.exception_handler(StarletteHTTPException)
async def http_error(request, error):
    code = {404: 'not_found', 409: 'conflict', 413: 'request_too_large', 422: 'invalid_request'}.get(error.status_code, 'http_error')
    return JSONResponse({'detail': error.detail, 'code': code}, status_code=error.status_code, headers=error.headers)


@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    details = [{field: entry[field] for field in ('loc', 'msg', 'type')} for entry in error.errors()]
    return JSONResponse({'detail': details, 'code': 'validation_failed'}, status_code=422)


@app.exception_handler(ProviderError)
async def provider_error(request, error):
    status = 404 if isinstance(error, ProviderNoCoverageError) else 503
    code = 'no_coverage' if status == 404 else 'invalid_data' if isinstance(error, ProviderDataError) else 'unavailable'
    return JSONResponse({'detail':str(error), 'code':code},status_code=status)


@app.exception_handler(IncompleteData)
async def incomplete_error(request, error):
    return JSONResponse({'detail': str(error), 'code': 'insufficient_data'}, status_code=422)


app.include_router(cash_router)
app.include_router(trade_routes_router)
app.include_router(instrument_routes_router)
app.include_router(valuation_routes_router)
app.include_router(cash_report_routes_router)
app.include_router(cash_import_router)
app.include_router(performance_routes_router)
app.include_router(data_export_routes_router)
app.include_router(portfolio_import_routes_router)
app.include_router(dividend_routes_router)
app.include_router(planning_router)
app.include_router(manual_wealth_router)
app.include_router(personal_cash_router)
app.include_router(price_alerts_router)
app.include_router(notifications_router)
app.include_router(access_router)
app.add_middleware(PrivateWorkspaceMiddleware)
