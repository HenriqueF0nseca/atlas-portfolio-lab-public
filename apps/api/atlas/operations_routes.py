import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from time import monotonic
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_serializer
from sqlalchemy import case, delete, func, select
from sqlalchemy.exc import OperationalError, TimeoutError as DatabaseTimeout
from sqlalchemy.orm import Session as DBSession

from .db import Cache
from .dependencies import db_session
from .provider import market_checks
from .telemetry import provider_counts, provider_failures, provider_requests


class HealthReady(BaseModel):
    status: Literal['ok']


class HealthUnavailable(BaseModel):
    status: Literal['unavailable']
    code: Literal['database_unavailable']


class ProviderCheck(BaseModel):
    status: str
    checked_at: str
    using_cache: bool


class ProviderHealth(BaseModel):
    name: str
    configured: bool
    rate_limited: bool
    quota_retry_at: datetime | None
    last_success: str | None
    success_by_category: dict[str, str]
    requests_by_category: dict[str, int]
    parallel_limit: int
    checks: dict[str, ProviderCheck]
    alerts: list[str]
    cache_hits: int

    @field_serializer('quota_retry_at')
    def serialize_quota_retry(self, stamp):
        return stamp.isoformat() if stamp else None


class MarketHealth(BaseModel):
    providers: list[ProviderHealth]


CacheCategory = Literal['search', 'eod', 'quote', 'intraday', 'div', 'splits', 'research']
CACHE_PREFIXES = {
    'search': ('search',), 'eod': ('eod',), 'quote': ('quote',), 'intraday': ('intraday', 'twelve'),
    'div': ('div-v2', 'dividend-calendar'), 'splits': ('splits',),
    'research': ('allocation-profile', 'etf-profile', 'financials', 'results', 'listing-status', 'exchange-countries'),
}


class CacheCount(BaseModel):
    category: CacheCategory
    rows: int


class MarketCache(BaseModel):
    categories: list[CacheCount]
    unmanaged_rows: int


class CacheRemoval(BaseModel):
    category: CacheCategory
    deleted: int


def operations_router(adapters):
    router = APIRouter(prefix='/api/v1', tags=['Operations'])

    @router.get('/health', response_model=HealthReady, responses={503: {'model': HealthUnavailable}})
    def health(db:DBSession=Depends(db_session)):
        try:
            db.execute(select(1))
        except (OperationalError, DatabaseTimeout):
            return JSONResponse({'status': 'unavailable', 'code': 'database_unavailable'}, status_code=503)
        return {'status':'ok'}


    def require_cache_operator():
        if os.getenv('ATLAS_OWNER_WORKSPACE') == '1':
            raise HTTPException(404, 'Recurso indisponível.')


    @router.get('/market-health', response_model=MarketHealth, dependencies=[Depends(require_cache_operator)])
    async def market_health(db: DBSession = Depends(db_session)):
        category_column = case((Cache.key.startswith('eod:EURUSD.FOREX:'), 'fx'),
                               else_=func.split_part(Cache.key, ':', 1))
        cache_rows = select(Cache.payload['source'].as_string().label('source'),
                            category_column.label('category'), Cache.fetched_at).subquery()
        categories = db.execute(select(cache_rows.c.source, cache_rows.c.category, func.max(cache_rows.c.fetched_at))
                                .group_by(cache_rows.c.source, cache_rows.c.category)).all()
        recorded = defaultdict(dict)
        for source, category, stamp in categories:
            name = {'div-v2': 'div', 'twelve': 'intraday'}.get(category, category)
            recorded[source][name] = max(stamp, recorded[source].get(name, stamp))
        remaining = {name: max(0, adapter.cooldown_until - monotonic())
                     for name, adapter in adapters.items()}
        return {'providers': [{
            'name': name, 'configured': bool(adapter.token),
            'rate_limited': remaining[name] > 0,
            'quota_retry_at': datetime.now(timezone.utc) + timedelta(seconds=remaining[name]) if remaining[name] else None,
            'last_success': max(recorded[name].values(), default=None), 'success_by_category': recorded[name],
            'requests_by_category': {category: count for (source, category), count in provider_requests.items() if source == name},
            'parallel_limit': adapter.request_gate.limit,
            'checks': {category: check for (source, category), check in market_checks.items() if source == name},
            'alerts': [category for (source, category), count in provider_failures.items() if source == name and count >= 3],
            'cache_hits': sum(count for (source, _, outcome), count in provider_counts.items() if source == name and outcome == 'hit'),
        } for name, adapter in adapters.items()]}


    @router.get('/market-cache', response_model=MarketCache, dependencies=[Depends(require_cache_operator)])
    def market_cache(db: DBSession = Depends(db_session)):
        entries = select(func.split_part(Cache.key, ':', 1).label('prefix')).subquery()
        rows = dict(db.execute(select(entries.c.prefix, func.count()).group_by(entries.c.prefix)).all())
        return {'categories': [{'category': category, 'rows': sum(rows.get(prefix, 0) for prefix in prefixes)}
                               for category, prefixes in CACHE_PREFIXES.items()],
                'unmanaged_rows': sum(rows.values()) - sum(rows.get(prefix, 0)
                                  for prefixes in CACHE_PREFIXES.values() for prefix in prefixes)}


    @router.delete('/market-cache/{category}', response_model=CacheRemoval, dependencies=[Depends(require_cache_operator)])
    def clear_market_cache(category: CacheCategory, db: DBSession = Depends(db_session)):
        result = db.execute(delete(Cache).where(func.split_part(Cache.key, ':', 1).in_(CACHE_PREFIXES[category])))
        db.commit()
        return {'category': category, 'deleted': result.rowcount}

    return router
