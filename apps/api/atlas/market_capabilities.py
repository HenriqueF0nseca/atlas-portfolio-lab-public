import logging
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from .db import MarketCloseCoverage, MarketProviderAttempt


logger = logging.getLogger(__name__)
Outcome = Literal['available', 'empty', 'quota', 'access', 'no_coverage', 'invalid_data', 'unavailable']
Category = Literal['search', 'eod', 'fx', 'div', 'intraday', 'quote']


class ProviderAttempt(BaseModel):
    outcome: Outcome
    checked_at: datetime
    using_cache: bool


class CloseCoverage(BaseModel):
    from_: date = Field(serialization_alias='from')
    through: date
    checked_at: datetime


class Capability(BaseModel):
    status: Literal['unsupported', 'unconfigured', 'unverified', 'observed']
    coverage: CloseCoverage | None = None
    last_attempt: ProviderAttempt | None = None
    last_available_at: datetime | None = None
    reference: str | None = None


class ProviderCapabilities(BaseModel):
    source: str
    categories: dict[Category, Capability]


class InstrumentCapabilities(BaseModel):
    instrument: str
    currency: str
    exchange: str
    providers: list[ProviderCapabilities]


def attempt_scope(key):
    parts = key.removeprefix('twelve:').split(':')
    category = parts[0]
    if category == 'intraday':
        return parts[2], 'intraday'
    if category == 'eod':
        return parts[1], 'fx' if parts[1] == 'EURUSD.FOREX' else 'eod'
    if category == 'ecb-fx':
        return parts[1] + '.ECB', 'fx'
    if category in ('div-v2', 'quote'):
        return parts[1], 'div' if category == 'div-v2' else 'quote'
    return None


def record_attempt(db, scope, source, outcome, checked_at, *, using_cache=False):
    symbol, category = scope
    table = MarketProviderAttempt.__table__
    statement = insert(table).values(
        instrument_id=symbol, source=source, category=category, outcome=outcome,
        checked_at=checked_at, using_cache=using_cache,
        last_available_at=checked_at if outcome == 'available' else None,
    )
    latest = statement.excluded.checked_at >= table.c.checked_at
    upsert = statement.on_conflict_do_update(
        index_elements=[table.c.instrument_id, table.c.source, table.c.category],
        set_={
            'checked_at': func.greatest(table.c.checked_at, statement.excluded.checked_at),
            'outcome': case((latest, statement.excluded.outcome), else_=table.c.outcome),
            'using_cache': case((latest, statement.excluded.using_cache), else_=table.c.using_cache),
            'last_available_at': func.greatest(table.c.last_available_at, statement.excluded.last_available_at),
        },
    )
    if outcome in ('available', 'empty'):
        db.execute(upsert)
        return
    try:
        # Persist diagnostics without committing any work in the caller's transaction.
        with db.get_bind().begin() as connection:
            connection.execute(upsert)
    except SQLAlchemyError:
        logger.warning('Falhou o registo de uma tentativa de dados de mercado.')


def instrument_capabilities(db, listing, *, eodhd, twelve, ecb_source):
    symbol = listing.id
    eod_fx = 'EURUSD.FOREX'
    ecb_fx = 'EURGBP.ECB' if listing.currency == 'GBP' else 'EURUSD.ECB'
    references = {symbol, eod_fx, ecb_fx}
    attempts = {(row.instrument_id, row.source, row.category): row for row in db.scalars(
        select(MarketProviderAttempt).where(MarketProviderAttempt.instrument_id.in_(references)))}
    bounds = {(row.instrument_id, row.source): row for row in db.scalars(
        select(MarketCloseCoverage).where(MarketCloseCoverage.instrument_id.in_(references)))}

    def capability(source, category, configured, supported, reference=None):
        target = reference or symbol
        attempt = attempts.get((target, source, category)) if supported else None
        coverage = bounds.get((target, source)) if supported and category in ('eod', 'fx') else None
        last_available = attempt.last_available_at if attempt else None
        if coverage and (last_available is None or coverage.checked_at > last_available):
            last_available = coverage.checked_at
        status = ('unsupported' if not supported else 'observed' if last_available else
                  'unconfigured' if not configured else 'unverified')
        return Capability(status=status, reference=reference if supported else None,
                          coverage=CloseCoverage(from_=coverage.first_date, through=coverage.last_date,
                                                 checked_at=coverage.checked_at) if coverage else None,
                          last_attempt=ProviderAttempt(outcome=attempt.outcome, checked_at=attempt.checked_at,
                                                       using_cache=attempt.using_cache) if attempt else None,
                          last_available_at=last_available)

    def provider(source, configured, support):
        return ProviderCapabilities(source=source, categories={
            category: capability(source, category, configured, supported, reference)
            for category, supported, reference in support
        })

    return InstrumentCapabilities(instrument=symbol, currency=listing.currency, exchange=listing.exchange, providers=[
        provider('EODHD', eodhd, [
            ('search', True, None), ('eod', True, None), ('quote', True, None), ('div', True, None),
            ('intraday', True, None), ('fx', listing.currency in {'USD', 'EUR'}, eod_fx),
        ]),
        provider('Twelve Data', twelve, [
            ('search', False, None), ('eod', False, None), ('fx', False, None), ('div', False, None),
            ('intraday', symbol.endswith('.US') or symbol == eod_fx, None),
        ]),
        provider(ecb_source, True, [('fx', listing.currency in {'EUR', 'USD', 'GBP'}, ecb_fx)]),
    ])
