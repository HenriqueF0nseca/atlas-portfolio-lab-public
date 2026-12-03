from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import Numeric, String, delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Mapped, Session, mapped_column

from .db import Base, Instrument
from .dependencies import db_session, instrument
from .market_services import recorded_quote
from .market_sessions import market_session
from .provider import ProviderError


router = APIRouter(prefix='/api/v1/price-alerts', tags=['Price alerts'])
Direction = Literal['above', 'below']


class PriceAlert(Base):
    __tablename__ = 'price_alerts'
    instrument_id: Mapped[str] = mapped_column(String, primary_key=True)
    direction: Mapped[str] = mapped_column(String(5), primary_key=True)
    currency: Mapped[str] = mapped_column(String(3))
    threshold: Mapped[Decimal] = mapped_column(Numeric(24, 8))


class AlertInput(BaseModel):
    threshold: Decimal = Field(gt=0, max_digits=24, decimal_places=8)


def rules(db, symbol):
    return db.scalars(select(PriceAlert).where(PriceAlert.instrument_id == symbol).order_by(PriceAlert.direction)).all()


def alert_value(row, met=None):
    return {'direction': row.direction, 'threshold': str(row.threshold), 'currency': row.currency, 'met': met}


@router.get('/monitor')
async def monitor_alerts(after: str | None = Query(None, pattern=r'^[A-Za-z0-9^_.-]{1,80}$'),
                         db: Session = Depends(db_session)):
    limit = 4
    query = select(PriceAlert.instrument_id).join(Instrument, Instrument.id == PriceAlert.instrument_id).distinct()
    if after is not None:
        query = query.where(PriceAlert.instrument_id > after)
    symbols = list(db.scalars(query.order_by(PriceAlert.instrument_id).limit(limit + 1)))
    data = [{'symbol': symbol, **await check_alerts(symbol, db)} for symbol in symbols[:limit]]
    return {'data': data, 'next_after': symbols[limit - 1] if len(symbols) > limit else None}


@router.get('/{symbol}')
def alerts(symbol: str, db: Session = Depends(db_session)):
    listing = instrument(db, symbol)
    return {'currency': listing.currency, 'alerts': [alert_value(row) for row in rules(db, symbol)]}


@router.put('/{symbol}/{direction}')
def set_alert(symbol: str, direction: Direction, body: AlertInput, db: Session = Depends(db_session)):
    listing = instrument(db, symbol)
    statement = insert(PriceAlert).values(instrument_id=symbol, direction=direction, currency=listing.currency,
                                         threshold=body.threshold)
    db.execute(statement.on_conflict_do_update(index_elements=['instrument_id', 'direction'],
                                              set_={'threshold': statement.excluded.threshold,
                                                    'currency': statement.excluded.currency}))
    db.commit()
    return {'direction': direction, 'threshold': str(body.threshold)}


@router.delete('/{symbol}/{direction}', status_code=204)
def remove_alert(symbol: str, direction: Direction, db: Session = Depends(db_session)):
    db.execute(delete(PriceAlert).where(PriceAlert.instrument_id == symbol, PriceAlert.direction == direction))
    db.commit()


def quote_status(data, session, observed):
    if not observed:
        return 'unavailable'
    if data.get('stale') or session.get('quote_state') == 'delayed':
        return 'delayed'
    if session['status'] == 'open':
        opens_at = session.get('opens_at')
        return 'delayed' if opens_at and observed < opens_at else 'available'
    if session.get('quote_state') == 'at_close':
        return 'last_close'
    return 'no_confirmed_session'


@router.get('/{symbol}/check')
async def check_alerts(symbol: str, db: Session = Depends(db_session)):
    listing = instrument(db, symbol)
    alerts = rules(db, symbol)
    if not alerts:
        return {'currency': listing.currency, 'status': 'empty', 'alerts': [], 'observation': None}
    try:
        quote = await recorded_quote(db, symbol)
    except ProviderError:
        quote = {'data': []}
    observation = next(iter(quote['data']), None)
    observed = datetime.fromisoformat(observation['as_of']) if observation else None
    session = market_session(symbol, datetime.now(timezone.utc), observed)
    status = quote_status(quote, session, observed)
    price = Decimal(observation['price']) if status in ('available', 'last_close') else None
    values = []
    for row in alerts:
        met = None
        if price is not None and row.currency == listing.currency:
            met = price >= row.threshold if row.direction == 'above' else price <= row.threshold
        values.append(alert_value(row, met))
    return {'currency': listing.currency, 'status': status, 'alerts': values, 'observation': observation,
            'market_status': session['status'], 'source': quote.get('source')}
